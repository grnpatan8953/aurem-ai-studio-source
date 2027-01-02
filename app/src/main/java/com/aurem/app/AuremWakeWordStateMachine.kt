package com.aurem.app

import kotlin.random.Random

/**
 * Coordinated foreground-only Hey AUREM voice lifecycle states.
 */
enum class AuremVoiceState {
    DISABLED,
    STANDBY,
    WAKE_DETECTED,
    GREETING,
    LISTENING,
    PROCESSING,
    SPEAKING,
    FOLLOW_UP,
    ERROR
}

enum class GreetingMode(val wireValue: String) {
    RANDOM("random"),
    FIXED("fixed"),
    SOUND_ONLY("sound_only");

    companion object {
        fun fromWire(raw: String?): GreetingMode = when (raw?.trim()?.lowercase()) {
            "fixed" -> FIXED
            "sound_only", "sound" -> SOUND_ONLY
            else -> RANDOM
        }
    }
}

/**
 * Shuffled non-repeating randomized greeting picker for EN / HI / GU.
 * Uses zero network / LLM calls.
 */
class AuremGreetingPicker(
    private val random: Random = Random.Default
) {
    private val bags = mutableMapOf<String, MutableList<String>>()
    private val lastPicked = mutableMapOf<String, String>()

    fun nextGreeting(languageTag: String, mode: GreetingMode): String {
        if (mode == GreetingMode.SOUND_ONLY) return ""
        val pool = poolFor(languageTag)
        if (mode == GreetingMode.FIXED) return pool.first()
        val key = normalizeKey(languageTag)
        val bag = bags.getOrPut(key) { mutableListOf() }
        if (bag.isEmpty()) {
            bag.addAll(pool)
            bag.shuffle(random)
            val prev = lastPicked[key]
            // Avoid consecutive repetition across bag refills
            if (bag.size > 1 && prev != null && bag.first() == prev) {
                val swapIdx = 1 + random.nextInt(bag.size - 1)
                val tmp = bag[0]
                bag[0] = bag[swapIdx]
                bag[swapIdx] = tmp
            }
        }
        val chosen = bag.removeAt(0)
        lastPicked[key] = chosen
        return chosen
    }

    private fun normalizeKey(tag: String): String = when (tag.trim().lowercase()) {
        "hi", "hi-in", "hindi" -> "hi-IN"
        "gu", "gu-in", "gujarati" -> "gu-IN"
        else -> "en-IN"
    }

    fun poolFor(languageTag: String): List<String> = when (normalizeKey(languageTag)) {
        "hi-IN" -> HI_GREETINGS
        "gu-IN" -> GU_GREETINGS
        else -> EN_GREETINGS
    }

    companion object {
        val EN_GREETINGS = listOf(
            "Yes, boss?",
            "At your service.",
            "I'm listening.",
            "Ready when you are.",
            "What's the mission?",
            "How can I help?",
            "Always ready, boss.",
            "Your command?"
        )

        val HI_GREETINGS = listOf(
            "जी बॉस?",
            "जी, बताइए।",
            "मैं सुन रहा हूँ।",
            "तैयार हूँ।",
            "क्या आदेश है?"
        )

        val GU_GREETINGS = listOf(
            "જી બોસ?",
            "જી, કહો.",
            "હું સાંભળી રહ્યો છું.",
            "તૈયાર છું.",
            "શું મદદ કરું?"
        )
    }
}

/**
 * Pure JVM-testable coordinator enforcing single microphone ownership,
 * foreground-only standby, TTS self-trigger blocking, and clean cancellation.
 */
class AuremWakeWordStateMachine {
    @Volatile var state: AuremVoiceState = AuremVoiceState.DISABLED
        private set
    @Volatile var heyAuremEnabled: Boolean = false
    @Volatile var activationSoundEnabled: Boolean = true
    @Volatile var greetingMode: GreetingMode = GreetingMode.RANDOM
    @Volatile var followUpEnabled: Boolean = true
    @Volatile var smartVoiceEnabled: Boolean = true
    @Volatile var followUpWindowMs: Long = DEFAULT_FOLLOW_UP_MS
    @Volatile var followUpDeadlineMs: Long = 0L
        private set
    @Volatile var foreground: Boolean = true
    @Volatile var authorized: Boolean = true
    @Volatile var permissionGranted: Boolean = false
    @Volatile var modelReady: Boolean = false

    fun canEnterStandby(): Boolean {
        return heyAuremEnabled && foreground && authorized && permissionGranted && modelReady
    }

    fun shouldWakeWordOwnMic(): Boolean = state == AuremVoiceState.STANDBY && canEnterStandby()

    fun shouldRecognizerOwnMic(): Boolean = state == AuremVoiceState.LISTENING

    fun syncStandby(): AuremVoiceState {
        if (state in setOf(
                AuremVoiceState.WAKE_DETECTED,
                AuremVoiceState.GREETING,
                AuremVoiceState.LISTENING,
                AuremVoiceState.PROCESSING,
                AuremVoiceState.SPEAKING
            )
        ) {
            if (!foreground || !authorized || !permissionGranted) {
                state = AuremVoiceState.DISABLED
                followUpDeadlineMs = 0L
            }
            return state
        }
        state = if (canEnterStandby()) AuremVoiceState.STANDBY else AuremVoiceState.DISABLED
        return state
    }

    fun onWakeDetected(): Boolean {
        if (!shouldWakeWordOwnMic()) return false
        state = AuremVoiceState.WAKE_DETECTED
        followUpDeadlineMs = 0L
        return true
    }

    fun onGreetingStarted(): Boolean {
        if (state != AuremVoiceState.WAKE_DETECTED) return false
        state = AuremVoiceState.GREETING
        return true
    }

    fun onStartListening(): Boolean {
        if (!foreground || !authorized || !permissionGranted) return false
        // Never allow SpeechRecognizer while greeting or speaking is active
        if (state == AuremVoiceState.GREETING || state == AuremVoiceState.SPEAKING) return false
        state = AuremVoiceState.LISTENING
        followUpDeadlineMs = 0L
        return true
    }

    fun onProcessingStarted() {
        if (state == AuremVoiceState.LISTENING || state == AuremVoiceState.STANDBY || state == AuremVoiceState.FOLLOW_UP || state == AuremVoiceState.DISABLED) {
            state = AuremVoiceState.PROCESSING
        }
    }

    fun onSpeakingStarted() {
        state = AuremVoiceState.SPEAKING
    }

    fun onResponseFinished(needsClarification: Boolean, nowMs: Long = System.currentTimeMillis()): AuremVoiceState {
        if (!foreground || !authorized || !permissionGranted) {
            state = AuremVoiceState.DISABLED
            followUpDeadlineMs = 0L
            return state
        }
        if (needsClarification || (followUpEnabled && heyAuremEnabled)) {
            state = AuremVoiceState.FOLLOW_UP
            followUpDeadlineMs = nowMs + followUpWindowMs
            return state
        }
        return returnToStandby()
    }

    fun onFollowUpExpired(nowMs: Long = System.currentTimeMillis()): AuremVoiceState {
        if (state == AuremVoiceState.FOLLOW_UP && nowMs >= followUpDeadlineMs) {
            return returnToStandby()
        }
        return state
    }

    fun returnToStandby(): AuremVoiceState {
        followUpDeadlineMs = 0L
        state = if (canEnterStandby()) AuremVoiceState.STANDBY else AuremVoiceState.DISABLED
        return state
    }

    fun onError(): AuremVoiceState {
        followUpDeadlineMs = 0L
        state = AuremVoiceState.ERROR
        return state
    }

    fun onBackgrounded() {
        foreground = false
        followUpDeadlineMs = 0L
        state = AuremVoiceState.DISABLED
    }

    fun onForegroundResumed() {
        foreground = true
        syncStandby()
    }

    fun onAccessRevoked() {
        authorized = false
        followUpDeadlineMs = 0L
        state = AuremVoiceState.DISABLED
    }

    companion object {
        const val DEFAULT_FOLLOW_UP_MS = 6500L

        private val CANCEL_PHRASES = setOf(
            "stop", "cancel", "never mind", "nevermind", "close", "dismiss",
            "ruko", "band karo", "bas", "rehne do",
            "બંધ કરો", "રદ કરો", "રોકો"
        )

        fun isCancelCommand(raw: String): Boolean {
            val clean = raw.trim().lowercase().replace(Regex("[.!?,]+$"), "").trim()
            return clean in CANCEL_PHRASES
        }
    }
}

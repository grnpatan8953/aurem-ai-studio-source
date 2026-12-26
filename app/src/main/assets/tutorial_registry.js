/* ============================================================================
 * AUREM Phase 3 — Centralized Bilingual Tutorial Registry (EN + ગુજરાતી)
 * ----------------------------------------------------------------------------
 * DEVELOPER CONVENTION (Mandatory for all future features):
 * Whenever you add a new tab, subtab, editor, export action, or dialog to AUREM:
 *   1. Add or update its tutorial entry inside TUTORIAL_REGISTRY below with
 *      verified live DOM selectors, English (`en`) & Gujarati (`gu`) copy, and
 *      appropriate `actionType` + `route` metadata.
 *   2. Add concise supermarket-staff bullet points to root `AUREM_WHATS_NEW.md`.
 *   3. Run `node --test app/src/test/js/*.test.mjs` to verify every selector
 *      exists in the UI and every step has valid bilingual copy.
 * ============================================================================ */

export const TUTORIAL_SCHEMA_VERSION = 1;

export const TUTORIAL_CATEGORIES = [
  {
    id: 'core',
    en: 'CORE Floor Walk & Print',
    gu: 'CORE ફ્લોર વોક અને પ્રિન્ટ'
  },
  {
    id: 'noncore',
    en: 'NON-CORE Walk & Boards',
    gu: 'NON-CORE વોક અને બોર્ડ્સ'
  },
  {
    id: 'custom',
    en: 'Custom & Creative Boards',
    gu: 'કસ્ટમ અને ક્રિએટિવ બોર્ડ્સ'
  },
  {
    id: 'stock',
    en: 'Stock, Barcode & Mall Audit',
    gu: 'સ્ટોક, બારકોડ અને મોલ ઓડિટ'
  },
  {
    id: 'import_history',
    en: 'Import, Excel & History',
    gu: 'ઇમ્પોર્ટ, એક્સેલ અને હિસ્ટ્રી'
  },
  {
    id: 'utilities',
    en: 'Account, Sound & Updates',
    gu: 'એકાઉન્ટ, સાઉન્ડ અને અપડેટ્સ'
  }
];

/**
 * Complete tutorial registry for every real feature currently in AUREM.
 * Supported actionTypes:
 *   - 'click'              : Advance when user taps target element.
 *   - 'input'              : Advance when user types/changes value in input/textarea.
 *   - 'change'             : Advance when select/checkbox/radio/file value changes.
 *   - 'details-open'       : Advance when a <details> section opens.
 *   - 'action-or-continue' : Advances on target click/input OR via Continue button
 *                            (for camera/external dialogs/print/optional actions).
 *   - 'info'               : Orientation/explanation step with Continue button.
 */
export const TUTORIAL_REGISTRY = [
  /* -------------------------------------------------------------------------
   * 1. CORE: Scan, Find & Board Editor
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'core_floor_walk',
    category: 'core',
    order: 1,
    supportsPracticeSample: true,
    estimatedMinutes: 2,
    title: {
      en: 'CORE: Scan, Quick Manual & Board Editor',
      gu: 'CORE: સ્કેન, ક્વિક મેન્યુઅલ અને બોર્ડ એડિટર'
    },
    summary: {
      en: 'Scan or search CORE items, edit board size and copies, add details, and finish a floor walk.',
      gu: 'CORE વસ્તુ સ્કેન અથવા શોધો, બોર્ડની સાઇઝ અને નકલો બદલો, વિગતો ઉમેરો અને ફ્લોર વોક પૂર્ણ કરો.'
    },
    steps: [
      {
        stepId: 'core_switch_tab',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#switchCore',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open CORE Mode',
          gu: 'CORE મોડ ખોલો'
        },
        en: 'CORE is used for FMCG and regular retail products (White & Yellow boards). Confirm you are in CORE.',
        gu: 'FMCG અને નિયમિત રિટેલ વસ્તુઓ (સફેદ અને પીળા બોર્ડ) માટે CORE વપરાય છે. ખાતરી કરો કે તમે CORE માં છો.'
      },
      {
        stepId: 'core_scan_or_manual',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#coreNewManualBtn',
        fallbackTarget: '#barcodeInput',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Add or Scan a Product',
          gu: 'વસ્તુ સ્કેન કરો અથવા મેન્યુઅલ ઉમેરો'
        },
        en: 'Tap "+ Quick Manual" to create a code-free CORE board right away, or type/scan a barcode above.',
        gu: 'કોડ વગર તરત CORE બોર્ડ બનાવવા "+ Quick Manual" દબાવો, અથવા ઉપર બારકોડ/કોડ નાખો.'
      },
      {
        stepId: 'core_search_box',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#coreProductSearch',
        fallbackTarget: '#barcodeInput',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Search by Product Name',
          gu: 'નામથી વસ્તુ શોધો'
        },
        en: 'When REG-STAT is imported, type any part of the product name here to pick it without scanning.',
        gu: 'REG-STAT ઇમ્પોર્ટ હોય ત્યારે સ્કેન કર્યા વગર વસ્તુ પસંદ કરવા અહીં નામના અક્ષરો લખો.'
      },
      {
        stepId: 'core_edit_name',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#editName',
        fallbackTarget: '#scanEditor',
        actionType: 'input',
        allowContinue: true,
        title: {
          en: 'Check or Edit Board Name',
          gu: 'બોર્ડ પરનું નામ તપાસો અથવા સુધારો'
        },
        en: 'Edit how the product name prints on the board. AUREM automatically keeps names uppercase for clarity.',
        gu: 'બોર્ડ પર નામ કેવું છપાશે તે અહીં બદલો. સ્પષ્ટતા માટે AUREM આપમેળે મોટા અક્ષરો રાખે છે.'
      },
      {
        stepId: 'core_size_copies',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#editSize',
        fallbackTarget: '#editCopies',
        actionType: 'change',
        allowContinue: true,
        title: {
          en: 'Pick Board Size & Copies',
          gu: 'બોર્ડ સાઇઝ અને નકલો પસંદ કરો'
        },
        en: 'Choose how many boards fit on one A4 sheet (from 1/20 small shelf tags up to Full A4).',
        gu: 'એક A4 શીટ પર કેટલા બોર્ડ જોઈએ તે પસંદ કરો (1/20 નાના ટેગથી Full A4 સુધી).'
      },
      {
        stepId: 'core_additional_info',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#coreAdditionalInfo summary',
        fallbackTarget: '#coreAdditionalInfo',
        actionType: 'details-open',
        allowContinue: true,
        title: {
          en: 'Additional Product Info & Price Override',
          gu: 'વધારાની માહિતી અને ભાવ ફેરફાર'
        },
        en: 'Expand this section to add quantity/unit (KG, G, LTR), extra board sizes, or override MRP/SP for this walk.',
        gu: 'વજન/માપ (KG, G, LTR), વધારાની સાઇઝ અથવા આ વોક પૂરતો MRP/SP બદલવા આ વિભાગ ખોલો.'
      },
      {
        stepId: 'core_save_board',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#saveEdit',
        fallbackTarget: '#scanEditor',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save Board & Move to Next',
          gu: 'બોર્ડ સેવ કરો અને આગળ વધો'
        },
        en: 'Tap "Save board & scan next" to save this board to your queue and view a quick preview.',
        gu: 'તમારી કતારમાં બોર્ડ સેવ કરવા અને નાનો પ્રિવ્યૂ જોવા "Save board & scan next" દબાવો.'
      },
      {
        stepId: 'core_finish_walk',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#finishWalk',
        fallbackTarget: '#saveWalk',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Finish or Save Floor Walk',
          gu: 'ફ્લોર વોક પૂર્ણ અથવા સેવ કરો'
        },
        en: 'When done scanning your aisle, tap "Finish Floor Walk" to archive it in History and review A4 sheets.',
        gu: 'તમારી લાઇન સ્કેન થઈ જાય એટલે History માં સાચવવા અને A4 શીટ જોવા "Finish Floor Walk" દબાવો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 2. CORE: Prepared Boards & A4 Printing
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'core_boards_print',
    category: 'core',
    order: 2,
    supportsPracticeSample: true,
    estimatedMinutes: 2,
    title: {
      en: 'CORE: A4 Preview, Bulk Edit & Print/PDF',
      gu: 'CORE: A4 પ્રિવ્યૂ, બલ્ક એડિટ અને પ્રિન્ટ/PDF'
    },
    summary: {
      en: 'Filter White vs Yellow Focus paper, bulk-edit sizes/copies, and export fast PDF or Print.',
      gu: 'સફેદ અને પીળા Focus કાગળ અલગ કરો, એકસાથે સાઇઝ/નકલો બદલો અને ઝડપી PDF અથવા પ્રિન્ટ કાઢો.'
    },
    steps: [
      {
        stepId: 'core_open_boards_tab',
        route: { mode: 'core', coreTab: 'boards' },
        target: '#coreNav [data-tab="boards"]',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Go to 02 Boards',
          gu: '02 Boards ટેબ ખોલો'
        },
        en: 'Tap "02 Boards" to preview A4 sheets, manage your prepared queue, and export PDFs.',
        gu: 'A4 શીટ પ્રિવ્યૂ જોવા, તૈયાર બોર્ડ જોવા અને PDF બનાવવા "02 Boards" દબાવો.'
      },
      {
        stepId: 'core_all_focus',
        route: { mode: 'core', coreTab: 'boards' },
        target: '#addAllFocus',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Add ALL Focus Boards (Optional)',
          gu: 'બધા Focus બોર્ડ ઉમેરો (વૈકલ્પિક)'
        },
        en: 'Use "Add ALL Focus boards" to quickly queue every active Focus product for YELLOW paper printing.',
        gu: 'પીળા (YELLOW) કાગળ માટેના બધા Focus બોર્ડ એક ક્લિકમાં ઉમેરવા "Add ALL Focus boards" વાપરો.'
      },
      {
        stepId: 'core_paper_filter',
        route: { mode: 'core', coreTab: 'boards' },
        target: '#paperChoices',
        actionType: 'change',
        allowContinue: true,
        title: {
          en: 'Select Paper Color & Layout',
          gu: 'કાગળનો રંગ અને લેઆઉટ પસંદ કરો'
        },
        en: 'Filter WHITE vs YELLOW paper here so colored Focus sheets are never mixed with white sheets.',
        gu: 'અહીંથી WHITE અથવા YELLOW કાગળ અલગ પસંદ કરો જેથી પીળા Focus બોર્ડ સફેદ કાગળ સાથે ભળી ન જાય.'
      },
      {
        stepId: 'core_bulk_edit',
        route: { mode: 'core', coreTab: 'boards' },
        target: '#coreBulkEditToggle',
        fallbackTarget: '#coreBoardsToggleBtn',
        actionType: 'click',
        allowContinue: true,
        title: {
          en: 'Bulk Edit & View Queue',
          gu: 'બલ્ક એડિટ અને બોર્ડ યાદી'
        },
        en: 'Tap "Bulk Edit" to change board size or copies across all selected boards at once, with Undo support.',
        gu: 'પસંદ કરેલા બધા બોર્ડની સાઇઝ અથવા નકલો એકસાથે બદલવા "Bulk Edit" દબાવો.'
      },
      {
        stepId: 'core_scan_queue',
        route: { mode: 'core', coreTab: 'boards' },
        target: '#coreBoardsScanBtn',
        fallbackTarget: '#coreBoardSearch',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Scan to Edit Queued Board',
          gu: 'કતારમાં રહેલું બોર્ડ સ્કેન કરીને સુધારો'
        },
        en: 'Tap Scan or search here to jump directly to any product already inside Boards to prepare.',
        gu: 'તૈયાર કરેલા બોર્ડની યાદીમાંથી કોઈ વસ્તુ તરત શોધીને સુધારવા અહીં Scan અથવા Search કરો.'
      },
      {
        stepId: 'core_export_pdf',
        route: { mode: 'core', coreTab: 'boards' },
        target: '#downloadTestPdf',
        fallbackTarget: '#printReview',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Turbo PDF, WhatsApp & Android Print',
          gu: 'ટર્બો PDF, WhatsApp અને એન્ડ્રોઇડ પ્રિન્ટ'
        },
        en: 'Share directly on WhatsApp, Save A4 PDF with the Turbo engine, or open Android Print Spooler.',
        gu: 'અહીંથી સીધું WhatsApp પર શેર કરો, ટર્બો એન્જિનથી A4 PDF સેવ કરો અથવા પ્રિન્ટ ડાયલોગ ખોલો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 3. NON-CORE: Floor Walk, Gujarati & Attributes
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'noncore_walk_edit',
    category: 'noncore',
    order: 3,
    supportsPracticeSample: true,
    estimatedMinutes: 2,
    title: {
      en: 'NON-CORE: Floor Walk, Gujarati & Special Tags',
      gu: 'NON-CORE: ફ્લોર વોક, ગુજરાતી નામ અને ખાસ ટેગ'
    },
    summary: {
      en: 'Scan or add NON-CORE items, enable Gujarati product names, Dual Price boards, PCS/Size/Warranty.',
      gu: 'NON-CORE વસ્તુ ઉમેરો, ગુજરાતી નામ, ડ્યુઅલ પ્રાઇસ બોર્ડ, PCS/સાઇઝ અને વોરંટી ઉમેરો.'
    },
    steps: [
      {
        stepId: 'nc_switch_tab',
        route: { mode: 'noncore', nonCoreSub: 'scan' },
        target: '#switchNonCore',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open NON-CORE Mode',
          gu: 'NON-CORE મોડ ખોલો'
        },
        en: 'Use NON-CORE for Home, Crockery, Garments, Toys, Plasticware, Appliances, and Seasonal displays.',
        gu: 'ઘરવપરાશ, ક્રોકરી, કપડાં, રમકડાં, પ્લાસ્ટિક અને સિઝનલ વસ્તુઓ માટે NON-CORE વાપરો.'
      },
      {
        stepId: 'nc_scan_or_manual',
        route: { mode: 'noncore', nonCoreSub: 'scan' },
        target: '#nNewManualScan',
        fallbackTarget: '#nBarcode',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Scan or Add Manual NON-CORE Item',
          gu: 'NON-CORE વસ્તુ સ્કેન કરો અથવા મેન્યુઅલ ઉમેરો'
        },
        en: 'Tap "+ Quick Manual" to build a custom-priced NON-CORE board right now, or scan/enter a Bansal CODE.',
        gu: 'તરત કસ્ટમ ભાવનું NON-CORE બોર્ડ બનાવવા "+ Quick Manual" દબાવો અથવા બારકોડ/કોડ નાખો.'
      },
      {
        stepId: 'nc_open_additional',
        route: { mode: 'noncore', nonCoreSub: 'scan' },
        target: '#nAdditionalInfo summary',
        fallbackTarget: '#nWalkEditCard',
        actionType: 'details-open',
        allowContinue: true,
        title: {
          en: 'Open Gujarati & Extra Attributes',
          gu: 'ગુજરાતી નામ અને વધારાની માહિતી ખોલો'
        },
        en: 'Expand "Additional Product Information" in the editor to access Gujarati names, Dual Price, PCS, Size & Warranty.',
        gu: 'ગુજરાતી નામ, ડ્યુઅલ પ્રાઇસ, PCS, સાઇઝ અને વોરંટી માટે "Additional Product Information" ખોલો.'
      },
      {
        stepId: 'nc_enable_gujarati',
        route: { mode: 'noncore', nonCoreSub: 'scan', openDetails: ['#nAdditionalInfo'] },
        target: '#nUseGujarati',
        fallbackTarget: '#nGujaratiName',
        actionType: 'change',
        allowContinue: true,
        title: {
          en: 'Enable Gujarati Product Name',
          gu: 'ગુજરાતી વસ્તુનું નામ ચાલુ કરો'
        },
        en: 'Check "ENABLE GUJARATI PRODUCT NAME" to type, paste, or generate crisp Gujarati text on your board.',
        gu: 'બોર્ડ પર સ્વચ્છ ગુજરાતી નામ છાપવા "ENABLE GUJARATI PRODUCT NAME" ચાલુ કરો.'
      },
      {
        stepId: 'nc_dual_price',
        route: { mode: 'noncore', nonCoreSub: 'scan', openDetails: ['#nAdditionalInfo'] },
        target: '#nDualPrice',
        fallbackTarget: '#nAdditionalInfo',
        actionType: 'change',
        allowContinue: true,
        title: {
          en: 'Dual Price Board Option',
          gu: 'ડ્યુઅલ પ્રાઇસ બોર્ડ (બે ભાવ)'
        },
        en: 'Check "Dual Price Board" whenever a single NON-CORE board needs two prices (like Two Sizes / Two Rates).',
        gu: 'જ્યારે એક જ બોર્ડ પર બે અલગ ભાવ દર્શાવવા હોય ત્યારે "Dual Price Board" ચાલુ કરો.'
      },
      {
        stepId: 'nc_save_walk_item',
        route: { mode: 'noncore', nonCoreSub: 'scan' },
        target: '#nSaveEdit',
        fallbackTarget: '#nFinishWalk',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save Product & Scan Next',
          gu: 'વસ્તુ સેવ કરો અને આગળ સ્કેન કરો'
        },
        en: 'Tap Save to lock the product into your NON-CORE walk and inspect its mini board preview.',
        gu: 'NON-CORE વોકમાં વસ્તુ સાચવવા અને તેનો નાનો પ્રિવ્યૂ જોવા Save દબાવો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 4. NON-CORE: Prepared Boards & Printing
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'noncore_boards_print',
    category: 'noncore',
    order: 4,
    supportsPracticeSample: true,
    estimatedMinutes: 2,
    title: {
      en: 'NON-CORE: Boards Queue & A4 Export',
      gu: 'NON-CORE: બોર્ડ યાદી અને A4 એક્સપોર્ટ'
    },
    summary: {
      en: 'Filter NON-CORE paper colors, switch Standard/Page Saver layout, search queued boards, and export.',
      gu: 'NON-CORE કાગળનો રંગ પસંદ કરો, Page Saver લેઆઉટ વાપરો અને PDF/WhatsApp/Print કરો.'
    },
    steps: [
      {
        stepId: 'nc_boards_subtab',
        route: { mode: 'noncore', nonCoreSub: 'boards' },
        target: '[data-nsub="boards"]',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open NON-CORE Boards',
          gu: 'NON-CORE Boards ખોલો'
        },
        en: 'Switch to "NON-CORE Boards" to review A4 previews, edit queued boards, or add all NON-CORE Focus items.',
        gu: 'A4 પ્રિવ્યૂ જોવા, બોર્ડ સુધારવા અથવા બધા Focus બોર્ડ ઉમેરવા "NON-CORE Boards" ખોલો.'
      },
      {
        stepId: 'nc_boards_focus_btn',
        route: { mode: 'noncore', nonCoreSub: 'boards' },
        target: '#nAllFocus',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Add ALL NON-CORE Focus Boards',
          gu: 'બધા NON-CORE Focus બોર્ડ ઉમેરો'
        },
        en: 'Load all NON-CORE Focus items automatically for YELLOW paper printing.',
        gu: 'પીળા કાગળ પર છાપવા માટે બધા NON-CORE Focus બોર્ડ એકસાથે ઉમેરો.'
      },
      {
        stepId: 'nc_boards_paper_select',
        route: { mode: 'noncore', nonCoreSub: 'boards' },
        target: 'input[name="nPaper"][value="WHITE"]',
        fallbackTarget: '#nPreview',
        actionType: 'change',
        allowContinue: true,
        title: {
          en: 'Select WHITE or YELLOW Paper',
          gu: 'WHITE અથવા YELLOW કાગળ પસંદ કરો'
        },
        en: 'Before PDF or Printing, select WHITE or YELLOW paper filter so Focus sheets never print on white paper.',
        gu: 'PDF કે પ્રિન્ટ પહેલાં WHITE અથવા YELLOW કાગળ પસંદ કરો જેથી Focus કાગળ મિક્સ ન થાય.'
      },
      {
        stepId: 'nc_boards_export',
        route: { mode: 'noncore', nonCoreSub: 'boards' },
        target: '#nPDF',
        fallbackTarget: '#nPrint',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save PDF, Share WhatsApp or Print',
          gu: 'PDF સેવ કરો, WhatsApp અથવા પ્રિન્ટ કરો'
        },
        en: 'Export multi-page A4 PDF in seconds, share via WhatsApp, or launch the Android Print Dialog.',
        gu: 'થોડી જ સેકંડમાં A4 PDF સેવ કરો, WhatsApp પર મોકલો અથવા એન્ડ્રોઇડ પ્રિન્ટ શરૂ કરો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 5. CUSTOM BOARDS: Notebook Boards & OCR
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'custom_notebook',
    category: 'custom',
    order: 5,
    supportsPracticeSample: false,
    estimatedMinutes: 2,
    title: {
      en: 'Notebook Boards: Photo OCR & Saved History',
      gu: 'નોટબુક બોર્ડ્સ: ફોટો OCR અને સાચવેલી હિસ્ટ્રી'
    },
    summary: {
      en: 'Capture notebook covers with OCR auto-fill, set MRP/SP and A4 sizing, and search saved notebooks.',
      gu: 'નોટબુકનો ફોટો પાડી વિગતો આપમેળે ભરો, MRP/SP અને સાઇઝ સેટ કરો અને જૂની નોટબુક શોધો.'
    },
    steps: [
      {
        stepId: 'nb_open_custom',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '[data-nsub="custom"]',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open CUSTOM BOARD',
          gu: 'CUSTOM BOARD ખોલો'
        },
        en: 'CUSTOM BOARD contains specialized tools: Notebook Boards, Round Boards, Loose Grocery, Smart Replica & AI Studio.',
        gu: 'CUSTOM BOARD માં નોટબુક બોર્ડ્સ, રાઉન્ડ બોર્ડ્સ, લૂઝ ગ્રોસરી, સ્માર્ટ રેપ્લિકા અને AI સ્ટુડિયો છે.'
      },
      {
        stepId: 'nb_photo_ocr',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#nbTakePhotoBtn',
        fallbackTarget: '#nbPhotoInput',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Take Photo or Choose Notebook Image',
          gu: 'નોટબુકનો ફોટો લો અથવા ગેલેરીમાંથી પસંદ કરો'
        },
        en: 'Capture the notebook cover back or front — offline OCR extracts brand, pages, dimensions, and MRP automatically.',
        gu: 'નોટબુકનો ફોટો લો — ઓફલાઇન OCR આપમેળે બ્રાન્ડ, પેજ, માપ અને MRP વાંચી લેશે.'
      },
      {
        stepId: 'nb_fill_details',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#nbName',
        fallbackTarget: '#nbBrand',
        actionType: 'input',
        allowContinue: true,
        title: {
          en: 'Verify Name, Brand & Price',
          gu: 'નામ, બ્રાન્ડ અને ભાવ તપાસો'
        },
        en: 'Review or type the Notebook Center Name (e.g. SINGLE LINE NOTE BOOK), Pages, MRP ₹, and Retail SP ₹.',
        gu: 'નોટબુકનું નામ, પેજની સંખ્યા, MRP ₹ અને વેચાણ ભાવ (SP ₹) ચકાસો અથવા લખો.'
      },
      {
        stepId: 'nb_save_export',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#nbSaveBtn',
        fallbackTarget: '#nbSavePdfBtn',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save Notebook Board & Print',
          gu: 'નોટબુક બોર્ડ સેવ કરો અને પ્રિન્ટ કાઢો'
        },
        en: 'Tap "Save Notebook Board" to store it in Notebook History, or export PDF / WhatsApp / Print directly.',
        gu: 'નોટબુક હિસ્ટ્રીમાં સાચવવા "Save Notebook Board" દબાવો અથવા સીધું PDF / WhatsApp / પ્રિન્ટ કરો.'
      },
      {
        stepId: 'nb_history_toggle',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#nbToggleSavedBtn',
        actionType: 'click',
        allowContinue: true,
        title: {
          en: 'Search Saved Notebook History',
          gu: 'સાચવેલા નોટબુક બોર્ડ્સ શોધો'
        },
        en: 'Tap "View History" to search past notebook boards by name, brand, or date and reload them anytime.',
        gu: 'જૂના નોટબુક બોર્ડ્સ નામ, બ્રાન્ડ અથવા તારીખ પ્રમાણે શોધવા અને ફરી છાપવા "View History" દબાવો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 6. CUSTOM BOARDS: Round Boards (15 per A4)
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'custom_round_boards',
    category: 'custom',
    order: 6,
    supportsPracticeSample: false,
    estimatedMinutes: 1,
    title: {
      en: 'Round Price Boards (15 per A4)',
      gu: 'રાઉન્ડ પ્રાઇસ બોર્ડ્સ (A4 દીઠ 15)'
    },
    summary: {
      en: 'Create multiple round ₹ price stickers arranged neatly 15 per A4 page.',
      gu: 'એક A4 પાનામાં 15 ગોળ ₹ ભાવના સ્ટિકર ઝડપથી બનાવો અને પ્રિન્ટ કરો.'
    },
    steps: [
      {
        stepId: 'round_enter_price',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#nRoundPrice',
        actionType: 'input',
        allowContinue: true,
        title: {
          en: 'Enter Round Price (₹)',
          gu: 'રાઉન્ડ બોર્ડનો ભાવ (₹) લખો'
        },
        en: 'Type the price you want printed inside the round board (e.g. 99 or 149).',
        gu: 'ગોળ બોર્ડમાં જે ભાવ છાપવો હોય તે લખો (દા.ત. 99 અથવા 149).'
      },
      {
        stepId: 'round_enter_qty',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#nRoundQty',
        actionType: 'input',
        allowContinue: true,
        title: {
          en: 'Set Number of Round Boards',
          gu: 'રાઉન્ડ બોર્ડની સંખ્યા નાખો'
        },
        en: 'Enter how many copies of that price sticker to add (15 stickers fit on each A4 sheet).',
        gu: 'તે ભાવના કેટલા ગોળ સ્ટિકર જોઈએ છે તે સંખ્યા લખો (એક A4 માં 15 આવે છે).'
      },
      {
        stepId: 'round_add_btn',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#nRoundBuild',
        actionType: 'click',
        allowContinue: true,
        title: {
          en: 'Add Boards to Preview',
          gu: 'પ્રિવ્યૂમાં બોર્ડ ઉમેરો'
        },
        en: 'Tap "Add Boards" to queue this price. You can mix multiple prices on the same sheet.',
        gu: 'આ ભાવ ઉમેરવા "Add Boards" દબાવો. તમે એક જ શીટમાં અલગ અલગ ભાવ પણ ભેગા કરી શકો છો.'
      },
      {
        stepId: 'round_export_btn',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#nRoundPdf',
        fallbackTarget: '#nRoundPrint',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save Round PDF or Print',
          gu: 'રાઉન્ડ બોર્ડ PDF સેવ અથવા પ્રિન્ટ કરો'
        },
        en: 'Review the A4 grid below and export via WhatsApp, Save round PDF, or Print.',
        gu: 'નીચે A4 પ્રિવ્યૂ તપાસો અને WhatsApp, Save round PDF અથવા પ્રિન્ટ કરો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 7. CUSTOM BOARDS: Loose Grocery Boards
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'custom_loose_grocery',
    category: 'custom',
    order: 7,
    supportsPracticeSample: true,
    estimatedMinutes: 2,
    title: {
      en: 'Loose Grocery Boards (Gujarati + English PER KG)',
      gu: 'લૂઝ ગ્રોસરી બોર્ડ્સ (ગુજરાતી + અંગ્રેજી પ્રતિ કિલો)'
    },
    summary: {
      en: 'Find machine codes 01–53, edit Gujarati/English names & PER KG prices, and export 1/1 A4 boards.',
      gu: 'મશીન કોડ 01–53 શોધો, ગુજરાતી/અંગ્રેજી નામ અને પ્રતિ કિલો ભાવ સુધારી 1/1 A4 બોર્ડ બનાવો.'
    },
    steps: [
      {
        stepId: 'loose_search',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#looseSearchInput',
        fallbackTarget: '#looseSelectProduct',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Find Loose Grocery Item (01–53)',
          gu: 'લૂઝ ગ્રોસરી વસ્તુ શોધો (01–53)'
        },
        en: 'Type machine code (e.g. 05), Bansal CODE, or item name, or select from the 53 assigned items dropdown.',
        gu: 'મશીન કોડ (દા.ત. 05), બંસલ કોડ અથવા નામ લખો, અથવા નીચેની 53 વસ્તુઓની યાદીમાંથી પસંદ કરો.'
      },
      {
        stepId: 'loose_price_edit',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#loosePriceInput',
        fallbackTarget: '#looseGujratiInput',
        actionType: 'input',
        allowContinue: true,
        title: {
          en: 'Set Retail Price ₹ (PER KG)',
          gu: 'પ્રતિ કિલો વેચાણ ભાવ (₹) નાખો'
        },
        en: 'Enter the daily PER KG selling price or tap "Stock Price" to pull from imported REG-STAT automatically.',
        gu: 'આજનો પ્રતિ કિલો ભાવ લખો અથવા REG-STAT માંથી ભાવ લેવા "Stock Price" દબાવો.'
      },
      {
        stepId: 'loose_save_memory',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#looseSaveMemoryBtn',
        fallbackTarget: '#loosePdfBtn',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save Custom Price & Export 1/1 A4',
          gu: 'કસ્ટમ ભાવ સેવ કરો અને 1/1 A4 કાઢો'
        },
        en: 'Tap "Save Custom Price" to remember this rate offline, then share on WhatsApp, Save 1/1 PDF, or Print.',
        gu: 'ભાવ ઓફલાઇન સાચવવા "Save Custom Price" દબાવો, પછી WhatsApp, PDF અથવા પ્રિન્ટ કરો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 8. CUSTOM BOARDS: Smart Replica 2.0
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'custom_smart_replica',
    category: 'custom',
    order: 8,
    supportsPracticeSample: false,
    estimatedMinutes: 2,
    title: {
      en: 'Smart Replica 2.0 (Photo to Editable Board)',
      gu: 'સ્માર્ટ રેપ્લિકા 2.0 (ફોટોમાંથી એડિટેબલ બોર્ડ)'
    },
    summary: {
      en: 'Photograph any printed board, auto-crop it, edit text layers, and export A4 replicas.',
      gu: 'કોઈપણ બોર્ડનો ફોટો પાડો, આપમેળે ક્રોપ કરો, લખાણના લેયર સુધારો અને A4 પ્રિન્ટ કાઢો.'
    },
    steps: [
      {
        stepId: 'rep_capture_img',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#repTakePhotoBtn',
        fallbackTarget: '#repFileInput',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Capture or Choose Existing Board Photo',
          gu: 'બોર્ડનો ફોટો પાડો અથવા ગેલેરીમાંથી પસંદ કરો'
        },
        en: 'Take a photo of an existing promotional board or pick an image file to start recreating it.',
        gu: 'હાજર પ્રમોશનલ બોર્ડનો ફોટો લો અથવા તેને ફરીથી બનાવવા ગેલેરીમાંથી ઇમેજ પસંદ કરો.'
      },
      {
        stepId: 'rep_create_btn',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#repCreateBtn',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Run Smart Auto-Crop & OCR Layers',
          gu: 'ઓટો-ક્રોપ અને OCR લેયર બનાવો'
        },
        en: 'Tap "Create Replica" to detect board edges automatically and turn detected text into editable layers.',
        gu: 'બોર્ડની કિનારી આપમેળે કાપવા અને લખાણને એડિટેબલ લેયર બનાવવા "Create Replica" દબાવો.'
      },
      {
        stepId: 'rep_layer_editor',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#repLayerEditorBox summary',
        fallbackTarget: '#repBoardSize',
        actionType: 'details-open',
        allowContinue: true,
        title: {
          en: 'Edit Text Layers & Output Size',
          gu: 'લખાણના લેયર અને સાઇઝ સુધારો'
        },
        en: 'Expand "Edit Text Layers" to adjust detected words, colors, or add labels, then set Board Size & Copies.',
        gu: 'શબ્દો, રંગ અથવા નવું લેબલ ઉમેરવા "Edit Text Layers" ખોલો, પછી Board Size અને Copies સેટ કરો.'
      },
      {
        stepId: 'rep_save_pdf',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#repSaveProjectBtn',
        fallbackTarget: '#repSavePdfBtn',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save Design, Save PDF or Print',
          gu: 'ડિઝાઇન સેવ કરો, PDF અથવા પ્રિન્ટ કરો'
        },
        en: 'Store the project in "My Saved Designs" or export a crisp A4 PDF / Print Sheet immediately.',
        gu: 'પ્રોજેક્ટને "My Saved Designs" માં સાચવો અથવા તરત જ A4 PDF / પ્રિન્ટ કરો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 9. CUSTOM BOARDS: AI Board Studio
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'custom_ai_studio',
    category: 'custom',
    order: 9,
    supportsPracticeSample: false,
    estimatedMinutes: 2,
    title: {
      en: 'AI Board Studio (Prompt, Option A/B & Export)',
      gu: 'AI બોર્ડ સ્ટુડિયો (પ્રોમ્પ્ટ, વિકલ્પ A/B અને એક્સપોર્ટ)'
    },
    summary: {
      en: 'Generate promotional artwork with Google Sign-In, add crisp Option B price overlays, and print.',
      gu: 'Google Sign-In સાથે પ્રમોશનલ ડિઝાઇન બનાવો, Option B થી ભાવ ઉમેરો અને પ્રિન્ટ કરો.'
    },
    steps: [
      {
        stepId: 'studio_auth_check',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#studioAuthStatus',
        fallbackTarget: '#studioSignInBtn',
        actionType: 'info',
        allowContinue: true,
        title: {
          en: 'Google Account & AI Daily Quota',
          gu: 'Google એકાઉન્ટ અને દૈનિક AI મર્યાદા'
        },
        en: 'AI Board Studio connects online and requires Google Sign-In. Offline floor walks never require sign-in.',
        gu: 'AI સ્ટુડિયો ઓનલાઇન કામ કરે છે અને Google Sign-In માંગે છે. ઓફલાઇન ફ્લોર વોક લોગિન વગર ચાલે છે.'
      },
      {
        stepId: 'studio_prompt_box',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#studioPrompt',
        actionType: 'input',
        allowContinue: true,
        title: {
          en: 'Describe Your Promotional Board',
          gu: 'તમારા પ્રમોશનલ બોર્ડનું વર્ણન લખો'
        },
        en: 'Describe the product, lighting, and festive mood (plus optional reference photo & Creative Direction below).',
        gu: 'વસ્તુ, બેકગ્રાઉન્ડ અને તહેવારનો મૂડ લખો (નીચે રેફરન્સ ફોટો અને સ્ટાઇલ પણ પસંદ કરી શકાય છે).'
      },
      {
        stepId: 'studio_generate_btn',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#studioGenerate',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Generate Creative Concepts',
          gu: 'ક્રિએટિવ ડિઝાઇન બનાવો'
        },
        en: 'Tap "Generate Creative Concepts" when online to render 1 to 10 high-resolution board options.',
        gu: 'ઓનલાઇન હો ત્યારે 1 થી 10 ક્રિએટિવ બોર્ડ બનાવવા "Generate Creative Concepts" દબાવો.'
      },
      {
        stepId: 'studio_option_b',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#btnOptionB',
        actionType: 'click',
        allowContinue: true,
        title: {
          en: 'Option A vs Option B Price Overlay',
          gu: 'Option A વિરુદ્ધ Option B ભાવ લેયર'
        },
        en: 'Tap Option B to stamp super-sharp Selling Price ₹, MRP ₹, B1G1/B1G2 badges, and Product Name over artwork.',
        gu: 'ડિઝાઇન પર સ્પષ્ટ SP ₹, MRP ₹, B1G1/B1G2 અને વસ્તુનું નામ ઉમેરવા Option B દબાવો.'
      },
      {
        stepId: 'studio_export',
        route: { mode: 'noncore', nonCoreSub: 'custom' },
        target: '#studioPdf',
        fallbackTarget: '#studioSave',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save Project, Save PDF or Print',
          gu: 'પ્રોજેક્ટ સેવ, PDF અથવા પ્રિન્ટ કરો'
        },
        en: 'Choose Physical Board Size & Copies above, then Save project or export PDF / WhatsApp / Print.',
        gu: 'ઉપર બોર્ડ સાઇઝ અને નકલો પસંદ કરી પ્રોજેક્ટ સેવ કરો અથવા PDF / WhatsApp / પ્રિન્ટ કરો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 10. STOCK: Stock / SP Lookup & Product Code Finder
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'stock_lookup_finder',
    category: 'stock',
    order: 10,
    supportsPracticeSample: true,
    estimatedMinutes: 2,
    title: {
      en: 'STOCK: Price Lookup & Product Code Finder',
      gu: 'STOCK: ભાવ તપાસ અને પ્રોડક્ટ કોડ ફાઇન્ડર'
    },
    summary: {
      en: 'Check Cost, SP, MRP, Opening/Closing stock & Supplier, or filter REG-STAT by MRP/SP/Name/Machine.',
      gu: 'Cost, SP, MRP, સ્ટોક અને સપ્લાયર જુઓ અથવા MRP/SP/નામ/મશીન કોડથી REG-STAT શોધો.'
    },
    steps: [
      {
        stepId: 'stock_open_tab',
        route: { mode: 'stock', stockSub: 'lookup' },
        target: '#switchStock',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open STOCK Mode',
          gu: 'STOCK મોડ ખોલો'
        },
        en: 'STOCK gives read-only Cost, Selling Price, MRP, Opening & Closing Qty, Last Purchase Date, and Supplier.',
        gu: 'STOCK માંથી વસ્તુની પડતર, SP, MRP, ઓપનિંગ/ક્લોઝિંગ સ્ટોક અને સપ્લાયર તરત જોઈ શકાય છે.'
      },
      {
        stepId: 'stock_search_input',
        route: { mode: 'stock', stockSub: 'lookup' },
        target: '#invSearch',
        fallbackTarget: '#invScan',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Scan or Search Any Product',
          gu: 'કોઈપણ વસ્તુ સ્કેન અથવા શોધો'
        },
        en: 'Type a barcode, Bansal CODE, or name (or tap Scan) to inspect full stock and pricing cards.',
        gu: 'પૂરી વિગત જોવા બારકોડ, બંસલ કોડ અથવા નામ લખો (અથવા Scan દબાવો).'
      },
      {
        stepId: 'stock_code_finder',
        route: { mode: 'stock', stockSub: 'lookup' },
        target: '#invFindMrp',
        fallbackTarget: '#invCodeFinderCard',
        actionType: 'input',
        allowContinue: true,
        title: {
          en: 'Filter REG-STAT in Product Code Finder',
          gu: 'Product Code Finder વડે REG-STAT ફિલ્ટર કરો'
        },
        en: 'Know only the MRP, SP, partial name, or Machine Code? Enter any combination here to find the Bansal CODE.',
        gu: 'ફક્ત MRP, SP, અધૂરું નામ કે મશીન કોડ ખબર હોય તો અહીં લખી બંસલ કોડ શોધો.'
      },
      {
        stepId: 'stock_run_finder',
        route: { mode: 'stock', stockSub: 'lookup' },
        target: '#invFindRunBtn',
        actionType: 'click',
        allowContinue: true,
        title: {
          en: 'Run Filter & Copy / Open Result',
          gu: 'ફિલ્ટર ચલાવો અને કોડ કોપી કરો'
        },
        en: 'Tap "Find Products" to list matching Bansal CODEs with one-tap Copy and Open in Stock Lookup.',
        gu: 'મળતા બંસલ કોડ જોવા "Find Products" દબાવો, ત્યાંથી સીધું Copy અથવા Open કરી શકાય છે.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 11. STOCK: Bansal Barcode Generator (Owner Controlled)
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'barcode_generator',
    category: 'stock',
    order: 11,
    supportsPracticeSample: false,
    estimatedMinutes: 2,
    title: {
      en: 'Generate Barcode (16-Digit Bansal Code 128)',
      gu: 'બારકોડ બનાવો (16-અંકનો બંસલ Code 128)'
    },
    summary: {
      en: 'Check Owner Control barcode access, scan/type exact 9-digit CODE + SP, and share/download barcode.',
      gu: 'ઓનર કંટ્રોલ પરમિશન જુઓ, 9-અંકનો કોડ + વેચાણ ભાવ નાખી 16-અંકનો બારકોડ બનાવો અને શેર કરો.'
    },
    steps: [
      {
        stepId: 'bc_subtab',
        route: { mode: 'stock', stockSub: 'barcode' },
        target: '#invSubtabBarcode',
        actionType: 'click',
        allowContinue: true,
        title: {
          en: 'Open Generate Barcode Subtab',
          gu: 'Generate Barcode વિભાગ ખોલો'
        },
        en: 'Switch from Stock Lookup to the "Generate Barcode" subtab.',
        gu: 'Stock Lookup માંથી "Generate Barcode" વિભાગમાં જાઓ.'
      },
      {
        stepId: 'bc_perm_status',
        route: { mode: 'stock', stockSub: 'barcode' },
        target: '#invBcPermCard',
        fallbackTarget: '#invBcReqBtn',
        actionType: 'info',
        allowContinue: true,
        title: {
          en: 'Owner Control Permission Status',
          gu: 'ઓનર કંટ્રોલ પરમિશન સ્ટેટસ'
        },
        en: 'Barcode generation is protected by Owner Control. If locked, enter an optional note and tap Request Permission.',
        gu: 'બારકોડ બનાવવા માટે ઓનરની મંજૂરી જરૂરી છે. લોક હોય તો નીચે નોંધ લખી Request Permission દબાવો.'
      },
      {
        stepId: 'bc_code_input',
        route: { mode: 'stock', stockSub: 'barcode' },
        target: '#invBcCode',
        fallbackTarget: '#invBcPermCard',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Enter or Scan 9-Digit Bansal CODE',
          gu: '9-અંકનો બંસલ કોડ નાખો અથવા સ્કેન કરો'
        },
        en: 'Enter all 9 digits (leading zeros preserved), or tap Scan on a 16-digit label to extract the 9-digit code.',
        gu: 'પૂરા 9 અંક લખો (આગળના શૂન્ય સહિત), અથવા Scan થી 16-અંકના લેબલમાંથી 9-અંક મેળવો.'
      },
      {
        stepId: 'bc_sp_input',
        route: { mode: 'stock', stockSub: 'barcode' },
        target: '#invBcSp',
        fallbackTarget: '#invBcPermCard',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Enter Selling Price Manually',
          gu: 'વેચાણ ભાવ (SP) જાતે લખો'
        },
        en: 'Always type Selling Price (SP ₹) manually — AUREM never guesses prices for 16-digit barcodes.',
        gu: 'વેચાણ ભાવ (SP ₹) હંમેશા જાતે લખો — AUREM બારકોડ માટે ક્યારેય ભાવની અટકળ કરતું નથી.'
      },
      {
        stepId: 'bc_generate_btn',
        route: { mode: 'stock', stockSub: 'barcode' },
        target: '#invBcGenerate',
        fallbackTarget: '#invBcPreviewCard',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Generate, WhatsApp Share & Download',
          gu: 'બારકોડ બનાવો, WhatsApp અને ડાઉનલોડ કરો'
        },
        en: 'Tap Generate Barcode to create a sharp Code 128 label, then share via WhatsApp or download PNG.',
        gu: 'સ્પષ્ટ Code 128 બારકોડ બનાવવા Generate Barcode દબાવો, પછી WhatsApp અથવા PNG ડાઉનલોડ કરો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 12. MALL AUDIT: Rack Verification & Audit Excel
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'mall_audit',
    category: 'stock',
    order: 12,
    supportsPracticeSample: true,
    estimatedMinutes: 2,
    title: {
      en: 'MALL AUDIT: Rack Tags & Excel Export/Import',
      gu: 'MALL AUDIT: રેક ચકાસણી અને એક્સેલ એક્સપોર્ટ'
    },
    summary: {
      en: 'Create racks and categories, save verified names & locations per product, and export Excel workbooks.',
      gu: 'રેક અને કેટેગરી બનાવો, વસ્તુનું સુધારેલું નામ અને જગ્યા સાચવો અને ઓડિટ એક્સેલ કાઢો.'
    },
    steps: [
      {
        stepId: 'audit_open_tab',
        route: { mode: 'audit' },
        target: '#switchAudit',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open MALL AUDIT Mode',
          gu: 'MALL AUDIT મોડ ખોલો'
        },
        en: 'Mall Audit permanently remembers corrected names, attributes, and Rack + Category locations per Bansal CODE.',
        gu: 'Mall Audit દરેક બંસલ કોડ માટે સુધારેલું નામ, વિગત અને રેક-કેટેગરી કાયમ માટે યાદ રાખે છે.'
      },
      {
        stepId: 'audit_rack_create',
        route: { mode: 'audit' },
        target: '#invRack',
        fallbackTarget: '#invRackNew',
        actionType: 'change',
        allowContinue: true,
        title: {
          en: 'Select or Create Rack & Category',
          gu: 'રેક અને કેટેગરી પસંદ કરો અથવા બનાવો'
        },
        en: 'Pick an existing Rack & Category or type a new one (like RACK-1 / TEA SECTION) and tap Create.',
        gu: 'હાજર રેક અને કેટેગરી પસંદ કરો અથવા નવું નામ લખી Create દબાવો.'
      },
      {
        stepId: 'audit_scan_find',
        route: { mode: 'audit' },
        target: '#invSearch',
        fallbackTarget: '#invScan',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Scan or Search Product in This Rack',
          gu: 'આ રેકની વસ્તુ સ્કેન અથવા શોધો'
        },
        en: 'Scan the product barcode or type its name/code to open its permanent audit form.',
        gu: 'વસ્તુનું ઓડિટ ફોર્મ ખોલવા બારકોડ સ્કેન કરો અથવા નામ/કોડ લખો.'
      },
      {
        stepId: 'audit_excel_export',
        route: { mode: 'audit' },
        target: '#invExportExcel',
        fallbackTarget: '#invBackup',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Export / Import Audit Excel & JSON Backup',
          gu: 'ઓડિટ એક્સેલ અને બેકઅપ એક્સપોર્ટ/ઇમ્પોર્ટ'
        },
        en: 'Export your complete Audit workbook (.xlsx with 9-digit text codes) or download a JSON Audit Backup anytime.',
        gu: 'સંપૂર્ણ ઓડિટ Excel (.xlsx) એક્સપોર્ટ કરો અથવા JSON ઓડિટ બેકઅપ ડાઉનલોડ કરો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 13. IMPORT: Datasets, Product Memory & Full ZIP Backup
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'import_data_safety',
    category: 'import_history',
    order: 13,
    supportsPracticeSample: false,
    estimatedMinutes: 2,
    title: {
      en: 'IMPORT: Datasets, Memory & Full Offline ZIP Backup',
      gu: 'IMPORT: ડેટાસેટ્સ, મેમરી અને સંપૂર્ણ ZIP બેકઅપ'
    },
    summary: {
      en: 'Import REG-STAT, ITEM_EANS & Focus lists, export Remembered Product Data, and take full ZIP backups.',
      gu: 'REG-STAT, ITEM_EANS અને Focus ફાઇલો ઇમ્પોર્ટ કરો, યાદ રાખેલો ડેટા અને સંપૂર્ણ ZIP બેકઅપ લો.'
    },
    steps: [
      {
        stepId: 'imp_open_tab',
        route: { mode: 'import' },
        target: '#switchImport',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open IMPORT Mode',
          gu: 'IMPORT મોડ ખોલો'
        },
        en: 'Manage all offline reports, remembered product memory, batch Excel uploads, and full backups here.',
        gu: 'અહીંથી સ્ટોક રિપોર્ટ, યાદ રાખેલી વસ્તુઓની વિગત, બલ્ક એક્સેલ અને સંપૂર્ણ બેકઅપ સંભાળો.'
      },
      {
        stepId: 'imp_dataset_tiles',
        route: { mode: 'import' },
        target: '.import-datasets-grid',
        fallbackTarget: '#importBoth',
        actionType: 'info',
        allowContinue: true,
        title: {
          en: '4 Dataset Tiles (Independent Updates)',
          gu: '4 ડેટાસેટ ટાઇલ્સ (અલગ-અલગ અપડેટ)'
        },
        en: 'Update REG-STAT daily without losing ITEM_EANS or Focus lists — select one or more files, then tap Import/update.',
        gu: 'ITEM_EANS કે Focus યાદી ગુમાવ્યા વગર રોજ ફક્ત REG-STAT અપડેટ કરી શકાય છે.'
      },
      {
        stepId: 'imp_product_memory',
        route: { mode: 'import' },
        target: '#exportProductMemoryBtn',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Remembered Product Data (By Bansal CODE)',
          gu: 'યાદ રાખેલી વસ્તુનો ડેટા (બંસલ કોડ મુજબ)'
        },
        en: 'Share corrected product names, quantities, and attributes across phones via EXPORT DATA / IMPORT DATA.',
        gu: 'સુધારેલા નામ અને માપ બીજા ફોનમાં લઈ જવા EXPORT DATA / IMPORT DATA વાપરો.'
      },
      {
        stepId: 'imp_full_zip_backup',
        route: { mode: 'import' },
        target: '#auremBackupAll',
        fallbackTarget: '#auremRestoreMode',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Data Safety: Full Offline .ZIP Backup',
          gu: 'ડેટા સુરક્ષા: સંપૂર્ણ ઓફલાઇન .ZIP બેકઅપ'
        },
        en: 'Back up all walks, history, audit locations, loose prices, notebooks, replicas & AI designs in one verified .ZIP.',
        gu: 'બધા વોક, હિસ્ટ્રી, ઓડિટ, લૂઝ ભાવ, નોટબુક અને ડિઝાઇન એક જ .ZIP ફાઇલમાં સુરક્ષિત સાચવો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 14. IMPORT: Bulk Excel -> Boards 2.0
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'bulk_excel_import',
    category: 'import_history',
    order: 14,
    supportsPracticeSample: false,
    estimatedMinutes: 2,
    title: {
      en: 'Excel -> Boards 2.0 (Batch & Manual Upload)',
      gu: 'એક્સેલમાંથી એકસાથે બોર્ડ્સ 2.0 (બલ્ક અપલોડ)'
    },
    summary: {
      en: 'Upload XLSX/CSV spreadsheets to auto-create dozens of CORE or NON-CORE boards at once.',
      gu: 'XLSX/CSV શીટ અપલોડ કરીને એકસાથે અનેક CORE અથવા NON-CORE બોર્ડ્સ તૈયાર કરો.'
    },
    steps: [
      {
        stepId: 'bulk_card_intro',
        route: { mode: 'import' },
        target: '.bulk-excel-card',
        fallbackTarget: '#bulkExcelMount',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Upload Excel / CSV / TSV Sheet',
          gu: 'Excel / CSV / TSV ફાઇલ પસંદ કરો'
        },
        en: 'Scroll to "Excel -> Boards 2.0" and choose your spreadsheet. Rows with blank CODE become code-free Manual NON-CORE boards.',
        gu: '"Excel -> Boards 2.0" માં જઈ ફાઇલ પસંદ કરો. ખાલી CODE વાળી લાઇન આપમેળે મેન્યુઅલ NON-CORE બોર્ડ બની જશે.'
      },
      {
        stepId: 'bulk_remember_chk',
        route: { mode: 'import' },
        target: '#bulkSummaryNotice',
        fallbackTarget: '.bulk-excel-card',
        actionType: 'info',
        allowContinue: true,
        title: {
          en: 'Validate Columns, Filter & Push to Queue',
          gu: 'કોલમ તપાસો, ફિલ્ટર કરો અને કતારમાં મોકલો'
        },
        en: 'Once a sheet loads, map any custom columns, review valid/invalid counters, and tap Prepare CORE or NON-CORE Boards.',
        gu: 'શીટ લોડ થયા પછી કોલમ મેપિંગ તપાસો અને Prepare CORE અથવા NON-CORE Boards દબાવો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 15. HISTORY: Floor Walks & Print Replay
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'history_replay',
    category: 'import_history',
    order: 15,
    supportsPracticeSample: false,
    estimatedMinutes: 1,
    title: {
      en: 'HISTORY: Filter, Edit Saved Walks & Reprint',
      gu: 'HISTORY: જૂના વોક ફિલ્ટર કરો, સુધારો અને ફરી છાપો'
    },
    summary: {
      en: 'Open saved Floor Walks & Print Jobs by date or mode, edit safely with Save Changes / Copy, or reprint.',
      gu: 'તારીખ કે મોડ મુજબ જૂના ફ્લોર વોક ખોલો, સુધારીને Save Changes/Copy કરો અથવા ફરી પ્રિન્ટ કરો.'
    },
    steps: [
      {
        stepId: 'hist_open_tab',
        route: { mode: 'history' },
        target: '#switchHistory',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open HISTORY Mode',
          gu: 'HISTORY મોડ ખોલો'
        },
        en: 'All completed Floor Walks and exported PDF/Print batches are archived here offline.',
        gu: 'પૂર્ણ થયેલા બધા ફ્લોર વોક અને પ્રિન્ટ જોબ અહીં ઓફલાઇન સચવાયેલા રહે છે.'
      },
      {
        stepId: 'hist_toggle_drawer',
        route: { mode: 'history' },
        target: '#toggleHistoryViewBtn',
        actionType: 'click',
        allowContinue: true,
        title: {
          en: 'Open Saved Records',
          gu: 'સાચવેલી હિસ્ટ્રી ખોલો'
        },
        en: 'Tap "View History" to reveal saved Floor Walks, CORE Print History, and NON-CORE Print History.',
        gu: 'સાચવેલા ફ્લોર વોક અને પ્રિન્ટ હિસ્ટ્રી જોવા "View History" દબાવો.'
      },
      {
        stepId: 'hist_filter_controls',
        route: { mode: 'history' },
        target: '.history-category-pills',
        fallbackTarget: '#historyDateFilter',
        actionType: 'click',
        allowContinue: true,
        title: {
          en: 'Filter by Date or Category',
          gu: 'તારીખ અથવા કેટેગરીથી ફિલ્ટર કરો'
        },
        en: 'Use the Date picker or category pills (CORE Walks, NON-CORE Walks, Print jobs) to locate past jobs fast.',
        gu: 'જૂનું કામ તરત શોધવા તારીખ અથવા કેટેગરી બટનો વાપરો.'
      }
    ]
  },

  /* -------------------------------------------------------------------------
   * 16. UTILITIES: Google Sign-In, Sound, Updates & Owner Access
   * ------------------------------------------------------------------------- */
  {
    tutorialId: 'utilities_updates_auth',
    category: 'utilities',
    order: 16,
    supportsPracticeSample: false,
    estimatedMinutes: 2,
    title: {
      en: 'Header Tools: Sign-In, Scan Sound, Updates & Theme',
      gu: 'હેડર ટૂલ્સ: સાઇન-ઇન, સ્કેન સાઉન્ડ, અપડેટ અને થીમ'
    },
    summary: {
      en: 'Manage Google Sign-In & Owner Access, toggle scanner beep ON/OFF, check app updates, and switch theme.',
      gu: 'Google એકાઉન્ટ અને ઓનર મંજૂરી, સ્કેનર બીપ ચાલુ/બંધ, એપ અપડેટ અને થીમ સેટિંગ્સ જાણો.'
    },
    steps: [
      {
        stepId: 'util_auth',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#authAccountMount',
        fallbackTarget: '#googleSignInBtn',
        actionType: 'info',
        allowContinue: true,
        title: {
          en: 'Google Account & Owner Authorization',
          gu: 'Google એકાઉન્ટ અને ઓનર મંજૂરી'
        },
        en: 'Sign in with Google to link your device with Owner Control, Barcode permission, and AI Studio.',
        gu: 'ઓનર કંટ્રોલ મંજૂરી, બારકોડ જનરેટર અને AI સ્ટુડિયો માટે અહીં Google થી સાઇન ઇન કરો.'
      },
      {
        stepId: 'util_sound',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#scannerSoundToggle',
        actionType: 'click',
        allowContinue: true,
        title: {
          en: 'Toggle Scanner Beep (ON / OFF)',
          gu: 'સ્કેનર સાઉન્ડ ચાલુ / બંધ કરો'
        },
        en: 'Tap here (or inside the camera scanner) to turn the short scan-success confirmation beep ON or OFF.',
        gu: 'બારકોડ સ્કેન સફળ થાય ત્યારે વાગતી નાની બીપ ચાલુ અથવા બંધ કરવા અહીં દબાવો.'
      },
      {
        stepId: 'util_updates',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#checkUpdatesBtn',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Check Updates & What’s New',
          gu: 'એપ અપડેટ અને નવા ફીચર્સ જુઓ'
        },
        en: 'Tap "Updates" anytime to check for newer AUREM releases, read What’s New notes, and install safely.',
        gu: 'નવા AUREM વર્ઝન તપાસવા, "What\'s New" વાંચવા અને અપડેટ ઇન્સ્ટોલ કરવા "Updates" દબાવો.'
      },
      {
        stepId: 'util_theme_help',
        route: { mode: 'core', coreTab: 'scan' },
        target: '#themeToggle',
        fallbackTarget: '#tutorialsHubBtn',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Dark/Light Theme & Reopen Tutorials Anytime',
          gu: 'ડાર્ક/લાઇટ થીમ અને ગમે ત્યારે ટ્યુટોરિયલ ખોલો'
        },
        en: 'Switch between Dark & Light mode here, and tap "Tutorials" in the top bar whenever you want a refresher.',
        gu: 'અહીંથી Dark/Light થીમ બદલો અને ફરી શીખવું હોય ત્યારે ઉપર "Tutorials" દબાવો.'
      }
    ]
  },
  {
    tutorialId: 'offer_manager_guide',
    category: 'import_history',
    order: 20,
    supportsPracticeSample: false,
    estimatedMinutes: 2,
    title: {
      en: 'Offer Date Manager: Track Start & Expiry Dates',
      gu: 'ઓફર ડેટ મેનેજર: શરૂ અને સમાપ્તિ તારીખો ટ્રેક કરો'
    },
    summary: {
      en: 'Import Excel or CSV offer sheets, confirm campaign dates, track daily Start and Expiry actions, and review campaign history.',
      gu: 'એક્સેલ અથવા CSV ઓફર શીટ ઇમ્પોર્ટ કરો, તારીખોની ખાતરી કરો, રોજના સ્ટાર્ટ અને એક્સપાયરી કામ ટ્રેક કરો અને હિસ્ટ્રી જુઓ.'
    },
    steps: [
      {
        stepId: 'om_open_tab',
        route: { mode: 'offers', offerSub: 'summary' },
        target: '#switchOffers',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open Offer Manager',
          gu: 'ઓફર મેનેજર ખોલો'
        },
        en: 'Tap OFFER MANAGER in the top navigation bar. This module tracks offer dates independently from board printing.',
        gu: 'ઉપરની બારમાં OFFER MANAGER દબાવો. આ વિભાગ બોર્ડ પ્રિન્ટિંગથી અલગ ઓફર તારીખો ટ્રેક કરે છે.'
      },
      {
        stepId: 'om_today_summary',
        route: { mode: 'offers', offerSub: 'summary' },
        target: '#omTabSummary',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: "Today's Summary & Action Queue",
          gu: 'આજનો સારાંશ અને કામની યાદી'
        },
        en: 'Overdue and pending Start/Expiry tasks for today appear first. Mark tasks complete manually — dates passing never auto-complete tasks.',
        gu: 'આજના બાકી અને મુદત વીતી ગયેલા સ્ટાર્ટ/એક્સપાયરી કામ પહેલાં દેખાય છે. કામ જાતે પૂર્ણ માર્ક કરો — તારીખ વીતવાથી આપમેળે પૂર્ણ થતું નથી.'
      },
      {
        stepId: 'om_import_file',
        route: { mode: 'offers', offerSub: 'import' },
        target: '#omOfferFile',
        fallbackTarget: '#omTabImport',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Import Excel or CSV Offer Sheet',
          gu: 'એક્સેલ અથવા CSV ઓફર ફાઇલ પસંદ કરો'
        },
        en: 'Choose a .xlsx, .csv, .tsv, or .txt offer sheet. AUREM detects title rows, flexible columns, leading zeros, and warns about combined sheets like ALL IN ONE.',
        gu: '.xlsx, .csv, .tsv અથવા .txt ફાઇલ પસંદ કરો. AUREM ટાઇટલ રો, અલગ કોલમ, આગળના શૂન્ય અને ALL IN ONE જેવી ડુપ્લિકેટ શીટની ચેતવણી આપે છે.'
      },
      {
        stepId: 'om_campaign_dates',
        route: { mode: 'offers', offerSub: 'import' },
        target: '#omCampaignType',
        fallbackTarget: '#omStartDate',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Set & Confirm Inclusive Campaign Dates',
          gu: 'ઓફરનો પ્રકાર અને તારીખો નક્કી કરો'
        },
        en: 'Pick the campaign type and enter Start/End dates (for FOCUS, use the month selector to propose dates). Expiry actions are scheduled the day AFTER the End Date.',
        gu: 'ઓફરનો પ્રકાર પસંદ કરીને શરૂ/અંત તારીખ નાખો (FOCUS માટે મહિનો પસંદ કરીને તારીખ મેળવી શકો છો). એક્સપાયરી કામ અંત તારીખના બીજા દિવસે આવે છે.'
      },
      {
        stepId: 'om_save_campaign',
        route: { mode: 'offers', offerSub: 'import' },
        target: '#omSaveCampaignBtn',
        fallbackTarget: '#omEndDate',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save with Duplicate Protection',
          gu: 'ડુપ્લિકેટ સુરક્ષા સાથે સેવ કરો'
        },
        en: 'When saving, if a similar campaign already exists you can create a separate campaign or update it while keeping previous revisions and completions.',
        gu: 'સેવ કરતી વખતે જો સમાન કેમ્પેઇન હોય તો નવું બનાવો અથવા જૂના રિવિઝન અને પૂર્ણ થયેલા કામ જાળવીને અપડેટ કરો.'
      },
      {
        stepId: 'om_history',
        route: { mode: 'offers', offerSub: 'history' },
        target: '#omTabHistory',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Campaign History & Revisions',
          gu: 'કેમ્પેઇન હિસ્ટ્રી અને રિવિઝન'
        },
        en: 'Search and filter active, upcoming, or expired campaigns here. Open any campaign to view products, revisions, source file, and task status.',
        gu: 'અહીં ચાલુ, આવનાર અને પૂર્ણ થયેલા કેમ્પેઇન શોધો અને ફિલ્ટર કરો. કોઈપણ કેમ્પેઇન ખોલીને વસ્તુઓ, રિવિઝન અને કામની સ્થિતિ જુઓ.'
      }
    ]
  },
  {
    tutorialId: 'vkf9_manager_guide',
    category: 'import_history',
    order: 21,
    supportsPracticeSample: false,
    estimatedMinutes: 2,
    title: {
      en: 'VKF9 Manager: Price Change Audit Book',
      gu: 'VKF9 મેનેજર: ભાવ ફેરફાર ઓડિટ બુક'
    },
    summary: {
      en: 'Record New SP and Reason before changing prices manually in R-SOFT VKF9, with optional barcode scan and append-only history.',
      gu: 'R-SOFT VKF9 માં જાતે ભાવ બદલતા પહેલાં નવો SP અને કારણ સેવ કરો — વૈકલ્પિક બારકોડ સ્કેન અને સુરક્ષિત હિસ્ટ્રી સાથે.'
    },
    steps: [
      {
        stepId: 'vkf9_open_tab',
        route: { mode: 'vkf9', vkf9View: 'new' },
        target: '#switchVkf9',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Open VKF9 Manager',
          gu: 'VKF9 મેનેજર ખોલો'
        },
        en: 'Tap VKF9 in the top navigation bar to open the append-only price-change audit log.',
        gu: 'ભાવ ફેરફાર ઓડિટ લોગ ખોલવા ઉપરની બારમાં VKF9 દબાવો.'
      },
      {
        stepId: 'vkf9_optional_scan',
        route: { mode: 'vkf9', vkf9View: 'new' },
        target: '#vkf9ScanBtn',
        fallbackTarget: '#vkf9ProductSearch',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Optional Scan or Search',
          gu: 'વૈકલ્પિક સ્કેન અથવા શોધ'
        },
        en: 'Optionally scan a barcode or search the imported Stock Report to capture Previous SP automatically. You can also skip this completely and still save.',
        gu: 'ઇચ્છો તો બારકોડ સ્કેન કરો અથવા સ્ટોક રિપોર્ટમાં શોધીને જૂનો SP મેળવો. આ વગર પણ તમે રેકોર્ડ સેવ કરી શકો છો.'
      },
      {
        stepId: 'vkf9_mandatory_fields',
        route: { mode: 'vkf9', vkf9View: 'new' },
        target: '#vkf9NewSp',
        fallbackTarget: '#vkf9ReasonSelect',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Enter Mandatory New SP & Reason',
          gu: 'ફરજિયાત નવો SP અને કારણ લખો'
        },
        en: 'Only New SP (greater than 0) and Reason are mandatory. Choose a preset reason or pick Other to type your own custom reason.',
        gu: 'ફક્ત નવો SP (0 થી વધુ) અને કારણ ફરજિયાત છે. આપેલું કારણ પસંદ કરો અથવા Other પસંદ કરીને પોતાનું કારણ લખો.'
      },
      {
        stepId: 'vkf9_save_record',
        route: { mode: 'vkf9', vkf9View: 'new' },
        target: '#vkf9SaveRecordBtn',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Save Audit Record Before R-SOFT',
          gu: 'R-SOFT પહેલાં ઓડિટ રેકોર્ડ સેવ કરો'
        },
        en: 'Tap Save Record to store a permanent snapshot. Then manually perform the price change inside R-SOFT VKF9.',
        gu: 'કાયમી રેકોર્ડ સેવ કરવા Save Record દબાવો. પછી R-SOFT VKF9 માં જાતે ભાવ બદલો.'
      },
      {
        stepId: 'vkf9_history',
        route: { mode: 'vkf9', vkf9View: 'history' },
        target: '#vkf9TabHistory',
        actionType: 'action-or-continue',
        allowContinue: true,
        title: {
          en: 'Search Append-Only History',
          gu: 'હિસ્ટ્રીમાં શોધો અને જુઓ'
        },
        en: 'Review saved entries newest-first, filter by Reason or Date, and tap any entry to see full historical details. Saved entries cannot be edited or deleted.',
        gu: 'નવીથી જૂની એન્ટ્રી જુઓ, કારણ અથવા તારીખથી ફિલ્ટર કરો અને પૂરી વિગત જોવા કોઈપણ એન્ટ્રી પર ટેપ કરો. સેવ કરેલ રેકોર્ડ બદલી કે ડિલીટ કરી શકાતો નથી.'
      }
    ]
  }
];

export function getTutorialById(tutorialId) {
  return TUTORIAL_REGISTRY.find(t => t.tutorialId === tutorialId) || null;
}

export function getTutorialsByCategory(categoryId = 'all') {
  const list = !categoryId || categoryId === 'all'
    ? [...TUTORIAL_REGISTRY]
    : TUTORIAL_REGISTRY.filter(t => t.category === categoryId);
  return list.sort((a, b) => (a.order || 999) - (b.order || 999));
}

export function searchTutorials(query = '', categoryId = 'all') {
  const base = getTutorialsByCategory(categoryId);
  const q = String(query || '').trim().toLowerCase();
  if (!q) return base;
  return base.filter(t => {
    const hay = [
      t.tutorialId,
      t.category,
      t.title?.en || '',
      t.title?.gu || '',
      t.summary?.en || '',
      t.summary?.gu || '',
      ...(t.steps || []).flatMap(s => [s.title?.en || '', s.title?.gu || '', s.en || '', s.gu || ''])
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });
}

export function getStepText(step, lang = 'en') {
  const l = lang === 'gu' ? 'gu' : 'en';
  return {
    title: step?.title?.[l] || step?.title?.en || '',
    body: step?.[l] || step?.en || ''
  };
}

export function validateTutorialRegistry(registry = TUTORIAL_REGISTRY) {
  const errors = [];
  const seenTutorials = new Set();
  const validCategories = new Set(TUTORIAL_CATEGORIES.map(c => c.id));
  const validActionTypes = new Set(['click', 'input', 'change', 'details-open', 'action-or-continue', 'info']);

  for (const tut of registry) {
    if (!tut.tutorialId) errors.push('Tutorial missing tutorialId');
    if (seenTutorials.has(tut.tutorialId)) errors.push(`Duplicate tutorialId: ${tut.tutorialId}`);
    seenTutorials.add(tut.tutorialId);

    if (!validCategories.has(tut.category)) errors.push(`${tut.tutorialId}: unknown category ${tut.category}`);
    if (!tut.title?.en?.trim()) errors.push(`${tut.tutorialId}: missing title.en`);
    if (!tut.title?.gu?.trim()) errors.push(`${tut.tutorialId}: missing title.gu`);
    if (!tut.summary?.en?.trim()) errors.push(`${tut.tutorialId}: missing summary.en`);
    if (!tut.summary?.gu?.trim()) errors.push(`${tut.tutorialId}: missing summary.gu`);
    if (!Array.isArray(tut.steps) || !tut.steps.length) {
      errors.push(`${tut.tutorialId}: must have at least 1 step`);
      continue;
    }

    const seenSteps = new Set();
    for (const step of tut.steps) {
      if (!step.stepId) errors.push(`${tut.tutorialId}: step missing stepId`);
      if (seenSteps.has(step.stepId)) errors.push(`${tut.tutorialId}: duplicate stepId ${step.stepId}`);
      seenSteps.add(step.stepId);
      if (!step.target) errors.push(`${tut.tutorialId}/${step.stepId}: missing target selector`);
      if (!validActionTypes.has(step.actionType)) errors.push(`${tut.tutorialId}/${step.stepId}: invalid actionType ${step.actionType}`);
      if (!step.title?.en?.trim() || !step.title?.gu?.trim()) errors.push(`${tut.tutorialId}/${step.stepId}: missing EN or GU step title`);
      if (!step.en?.trim() || !step.gu?.trim()) errors.push(`${tut.tutorialId}/${step.stepId}: missing EN or GU step instruction`);
    }
  }
  return { ok: errors.length === 0, errors };
}

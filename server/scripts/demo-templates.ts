import type { FieldDef, TemplateDefinition } from '../src/modules/m01-cdd/template.ts';

/**
 * SYNTHETIC DEMO TEMPLATES, shipped with the owner's explicit permission (docs/DECISIONS.md, D-04).
 * They exist to exercise the form builder and workflow. They are NOT a regulator-certified or
 * legally reviewed CDD questionnaire and must be replaced before any real use.
 *
 * Version 2 (platform 0.8): the business sector is chosen from a list and shows its own questions; the dealing is described by
 * payment mode, currency, amount, origin bank and origin country; documents are uploaded by category and type; fields carry
 * data roles so they can be filled from uploaded documents and found in the 360 Database; the extra checks are mandatory.
 */

const PURPOSE_HELP = 'In plain words: why they came to the firm, what they want to buy, sell or arrange, roughly how often, and how they will pay. '
  + 'For example: buying one apartment to live in, paid from savings.';

const incomeSources = [
  { value: 'salary', label: 'Salary / employment' },
  { value: 'business', label: 'Business income' },
  { value: 'investment', label: 'Investments' },
  { value: 'inheritance', label: 'Inheritance / gift' },
  { value: 'family_support', label: 'Family support' },
  { value: 'other', label: 'Other' },
];

/** Address as separate lines. Line 1 carries the "address" data role, so documents fill it and it is what other modules read. */
const addressFields = (prefix: string, label: string): FieldDef[] => [
  { id: `${prefix}address_line1`, label: `${label} 1`, type: 'text', required: true, maxLength: 200, dataRole: 'ADDRESS' },
  { id: `${prefix}address_line2`, label: `${label} 2`, type: 'text', required: false, maxLength: 200 },
  { id: `${prefix}city`, label: 'City', type: 'text', required: true, maxLength: 100 },
  { id: `${prefix}state`, label: 'State / Province / County', type: 'text', required: false, maxLength: 100 },
  { id: `${prefix}address_country`, label: 'Country', type: 'country', required: true },
];

const businessSector = (): FieldDef[] => {
  const sel = (id: string, label: string, sector: string, options: [string, string][]): FieldDef => ({
    id, label, type: 'select', required: true, showIf: { fieldId: 'business_sector', equals: sector }, options: options.map(([value, l]) => ({ value, label: l })) });
  return [
    { id: 'business_sector', label: 'Which line of business is this dealing in?', type: 'select', required: true,
      help: 'The questions below change with your choice.', options: [
        { value: 'real_estate', label: 'Real estate' }, { value: 'dpms', label: 'Dealers in precious metals and stones (DPMS)' },
        { value: 'lawyer', label: 'Lawyers and legal professionals' }, { value: 'accountant', label: 'Accountants and auditors' } ] },
    sel('re_transaction', 'What is the property dealing?', 'real_estate', [['purchase', 'Purchase'], ['sale', 'Sale'], ['lease', 'Lease'], ['other', 'Other']]),
    sel('re_property_type', 'Type of property', 'real_estate', [['residential', 'Residential'], ['commercial', 'Commercial'], ['land', 'Land'], ['off_plan', 'Off-plan']]),
    sel('dpms_item', 'What is being bought or sold?', 'dpms', [['gold', 'Gold'], ['silver', 'Silver or other metal'], ['diamonds', 'Diamonds'], ['gemstones', 'Other precious stones'], ['jewellery', 'Jewellery']]),
    sel('dpms_transaction', 'Kind of transaction', 'dpms', [['buy', 'Buying from the customer'], ['sell', 'Selling to the customer'], ['exchange', 'Exchange / refining']]),
    sel('law_service', 'Legal service requested', 'lawyer', [['company_formation', 'Company formation'], ['conveyancing', 'Property conveyancing'], ['client_money', 'Holding or moving client money'], ['litigation', 'Litigation or advice'], ['other', 'Other']]),
    sel('acc_service', 'Accounting service requested', 'accountant', [['bookkeeping', 'Bookkeeping'], ['audit', 'Audit or assurance'], ['tax', 'Tax advisory'], ['company_services', 'Company or trust services'], ['other', 'Other']]),
  ];
};

const dealing = (): FieldDef[] => [
  { id: 'payment_mode', label: 'How will the customer pay?', type: 'select', required: true, riskRole: 'PAYMENT_MODE', options: [
    { value: 'bank_transfer', label: 'Bank transfer' }, { value: 'cheque', label: 'Cheque' }, { value: 'card', label: 'Card' },
    { value: 'cash', label: 'Cash' }, { value: 'virtual_asset', label: 'Virtual asset (crypto)' }, { value: 'other', label: 'Other' } ] },
  { id: 'currency', label: 'Currency of the payment', type: 'currency', required: true, riskRole: 'CURRENCY' },
  { id: 'deal_value', label: 'Value of this dealing (in the currency above)', type: 'number', required: false, min: 0, format: 'amount' },
  { id: 'origin_bank', label: 'Name of the bank the money comes from', type: 'text', required: false, maxLength: 120, riskRole: 'ORIGIN_BANK',
    help: 'Leave empty if there is no bank (for example cash). The bank is checked against the list of sanctioned banks.' },
  { id: 'origin_country', label: 'Country the money comes from', type: 'country', required: false, riskRole: 'ORIGIN_COUNTRY' },
  { id: 'sanctioned_region', label: 'Does the dealing involve the sanctioned areas of Ukraine (Crimea, Donetsk, Luhansk and similar)?', type: 'yesno', required: true, riskRole: 'SANCTIONED_REGION' },
];

const riskQuestions = (pepLabel: string): FieldDef[] => [
  { id: 'sanctioned_flows', label: 'Does the customer earn money from, or send money to, a sanctioned country?', type: 'yesno', required: true, riskRole: 'SANCTIONED_FLOWS',
    help: 'Sanctioned countries are those on the firm sanctioned-country list (set by the Master Configurer). Answer Yes if any income comes from, or any payment goes to, such a country.' },
  { id: 'adverse_news', label: 'Is there adverse news about the customer?', type: 'yesno', required: true, riskRole: 'ADVERSE_NEWS',
    help: 'Negative media about crime, fraud, corruption or sanctions found in your own searches. The Screening button also searches public sources for you.' },
  { id: 'cash_use', label: 'Will the customer pay any part of the amount in cash?', type: 'yesno', required: true, riskRole: 'CASH_USE' },
  { id: 'pep_declared', label: pepLabel, type: 'yesno', required: true, riskRole: 'PEP', help: 'Self-declaration recorded by the maker.' },
];

const docCategories = (incorporationRequired: boolean) => [
  { id: 'identity', label: 'Identity Documents', required: true },
  { id: 'incorporation', label: 'Company Incorporation Documents', required: incorporationRequired },
  { id: 'financial', label: 'Financial Statements', required: false },
  { id: 'visit_reports', label: 'Client Visit Call Reports', required: false },
  { id: 'misc', label: 'Miscellaneous', required: false },
];

export const DEMO_INDIVIDUAL: TemplateDefinition = {
  sections: [
    { id: 'business', title: 'Line of business', repeatable: false, fields: businessSector() },
    {
      id: 'identity', title: 'Personal details', repeatable: false,
      fields: [
        { id: 'full_name', label: 'Full legal name (as in the passport)', type: 'text', required: true, showInList: true, maxLength: 200, dataRole: 'FULL_NAME' },
        { id: 'date_of_birth', label: 'Date of birth', type: 'date', required: true, noFuture: true, dataRole: 'DATE_OF_BIRTH' },
        { id: 'place_of_birth', label: 'Place of birth', type: 'text', required: false, maxLength: 120, dataRole: 'PLACE_OF_BIRTH' },
        { id: 'nationality', label: 'Nationality', type: 'country', required: true, riskRole: 'NATIONALITY' },
        { id: 'second_nationality', label: 'Second nationality (if dual national)', type: 'country', required: false, riskRole: 'SECOND_NATIONALITY' },
        { id: 'country_of_residence', label: 'Country of residence', type: 'country', required: true, riskRole: 'RESIDENCE_COUNTRY' },
        { id: 'passport_number', label: 'Passport number', type: 'text', required: false, maxLength: 20, dataRole: 'PASSPORT_NUMBER' },
        { id: 'passport_issue_date', label: 'Passport issue date', type: 'date', required: false, noFuture: true, dataRole: 'PASSPORT_ISSUE_DATE' },
        { id: 'passport_expiry_date', label: 'Passport expiry date', type: 'date', required: false, dataRole: 'PASSPORT_EXPIRY_DATE' },
        { id: 'national_id_number', label: 'National ID (no dashes)', type: 'text', required: false, maxLength: 30, dataRole: 'NATIONAL_ID_NUMBER' },
        { id: 'national_id_issue_date', label: 'National ID issue date', type: 'date', required: false, noFuture: true, dataRole: 'NATIONAL_ID_ISSUE_DATE' },
        { id: 'national_id_expiry_date', label: 'National ID expiry date', type: 'date', required: false, dataRole: 'NATIONAL_ID_EXPIRY_DATE' },
        { id: 'email', label: 'E-mail', type: 'email', required: false, dataRole: 'EMAIL' },
        { id: 'phone', label: 'Phone', type: 'text', required: false, maxLength: 30, dataRole: 'PHONE' },
        ...addressFields('', 'Address line'),
      ],
    },
    {
      id: 'funds', title: 'Occupation and source of funds', repeatable: false,
      fields: [
        { id: 'occupation', label: 'Occupation', type: 'text', required: true, dataRole: 'OCCUPATION' },
        { id: 'income_type', label: 'Is the customer salaried or self-employed?', type: 'select', required: true, riskRole: 'INCOME_TYPE', options: [
          { value: 'salaried', label: 'Salaried (employed by someone else)' }, { value: 'self_employed', label: 'Self-employed (own business or professional practice)' } ] },
        { id: 'employer', label: 'Employer / business name', type: 'text', required: false },
        { id: 'nature_of_business', label: 'Nature of business (for self-employed)', type: 'longtext', required: true, showIf: { fieldId: 'income_type', equals: 'self_employed' },
          help: 'What the business does, who its customers are and how long it has been running.' },
        { id: 'annual_income_currency', label: 'Currency of income and wealth', type: 'currency', required: true },
        { id: 'annual_income', label: 'Annual income (total of the sources listed in the next section)', type: 'number', required: false, min: 0, format: 'amount', currencyFieldId: 'annual_income_currency',
          sumOf: { sectionId: 'income_sources', fieldId: 'income_amount' }, help: 'Calculated for you. Add each source of income in the next section.' },
        { id: 'estimated_wealth', label: 'Estimated wealth', type: 'number', required: true, min: 0, format: 'amount', currencyFieldId: 'annual_income_currency',
          help: 'The customer\'s total wealth: savings, property, investments and business interests, less debts. Your best estimate, in the currency chosen above.' },
        { id: 'source_of_wealth', label: 'Source of wealth', type: 'longtext', required: true,
          help: 'How the customer built up their overall wealth, not just the money for this deal. For example: 20 years running a family trading business, sale of a property, inheritance.' },
        { id: 'expected_annual_activity', label: 'Expected value of dealings per year (AED)', type: 'number', required: false, min: 0, format: 'amount',
          help: 'Your best estimate of the total amount the customer will transact through the firm in a year.' },
      ],
    },
    {
      id: 'income_sources', title: 'Annual income: sources', repeatable: true, minItems: 1, maxItems: 12,
      fields: [
        { id: 'income_source', label: 'Source of income', type: 'select', required: true, options: incomeSources },
        { id: 'income_amount', label: 'Annual amount', type: 'number', required: true, min: 0, format: 'amount', currencyFrom: { sectionId: 'funds', fieldId: 'annual_income_currency' } },
      ],
    },
    {
      id: 'relationship', title: 'Why the customer is dealing with us', repeatable: false,
      fields: [
        { id: 'purpose', label: 'What does the customer want from us, and what do they plan to do?', type: 'longtext', required: true, help: PURPOSE_HELP },
        ...dealing(),
      ],
    },
    { id: 'risk_questions', title: 'Risk questions (answer for the risk assessment)', repeatable: false, fields: riskQuestions('Customer declares being a politically exposed person') },
  ],
  documentCategories: docCategories(false),
};

export const DEMO_COMPANY: TemplateDefinition = {
  sections: [
    { id: 'business', title: 'Line of business', repeatable: false, fields: businessSector() },
    {
      id: 'company', title: 'Company details', repeatable: false,
      fields: [
        { id: 'legal_name', label: 'Legal name', type: 'text', required: true, showInList: true, maxLength: 200, dataRole: 'COMPANY_NAME' },
        { id: 'trade_licence_number', label: 'Trade licence / registration number', type: 'text', required: true, maxLength: 60, dataRole: 'LICENCE_NUMBER' },
        { id: 'country_of_incorporation', label: 'Country of incorporation', type: 'country', required: true, riskRole: 'NATIONALITY' },
        { id: 'country_of_operation', label: 'Country the company mainly operates from', type: 'country', required: true, riskRole: 'RESIDENCE_COUNTRY' },
        { id: 'incorporation_date', label: 'Date of incorporation', type: 'date', required: false, noFuture: true, dataRole: 'INCORPORATION_DATE' },
        ...addressFields('registered_', 'Registered address line'),
        { id: 'business_activity', label: 'Nature of business', type: 'longtext', required: true, dataRole: 'BUSINESS_ACTIVITY' },
        { id: 'ubo_experience', label: 'Experience of the UBOs', type: 'longtext', required: false, help: 'The relevant business and professional experience of the ultimate beneficial owners, in plain words.' },
        { id: 'contact_email', label: 'Contact e-mail', type: 'email', required: false, dataRole: 'EMAIL' },
        { id: 'contact_phone', label: 'Contact phone', type: 'text', required: false, maxLength: 30, dataRole: 'PHONE' },
      ],
    },
    {
      id: 'related_parties', title: 'Related parties (beneficial owners, shareholders, directors, signatories)', repeatable: true, minItems: 1, maxItems: 20,
      fields: [
        { id: 'party_name', label: 'Full name', type: 'text', required: true, maxLength: 200, dataRole: 'PARTY_NAME' },
        { id: 'party_role', label: 'Role', type: 'select', required: true, options: [
          { value: 'ubo', label: 'Beneficial owner' }, { value: 'shareholder', label: 'Shareholder' },
          { value: 'director', label: 'Director' }, { value: 'signatory', label: 'Authorised signatory' } ] },
        { id: 'ownership_percent', label: 'Ownership %', type: 'number', required: false, min: 0, max: 100, riskRole: 'PARTY_PERCENT' },
        { id: 'nationality', label: 'Nationality', type: 'country', required: true, riskRole: 'PARTY_NATIONALITY' },
        { id: 'country_of_residence', label: 'Country of residence', type: 'country', required: true, riskRole: 'PARTY_RESIDENCE' },
        { id: 'date_of_birth', label: 'Date of birth', type: 'date', required: false, noFuture: true },
        { id: 'id_number', label: 'Passport or National ID (no dashes)', type: 'text', required: false, maxLength: 50 },
      ],
    },
    {
      id: 'relationship', title: 'Why the customer is dealing with us', repeatable: false,
      fields: [
        { id: 'purpose', label: 'What does the customer want from us, and what do they plan to do?', type: 'longtext', required: true, help: PURPOSE_HELP },
        { id: 'expected_annual_activity', label: 'Expected value of dealings per year (AED)', type: 'number', required: false, min: 0, format: 'amount',
          help: 'Your best estimate of the total amount the customer will transact through the firm in a year.' },
        ...dealing(),
      ],
    },
    { id: 'risk_questions', title: 'Risk questions (answer for the risk assessment)', repeatable: false, fields: riskQuestions('Is any owner, director or signatory a politically exposed person?') },
    {
      id: 'edd', title: 'Extra checks for higher-risk customers', repeatable: false,
      fields: [
        { id: 'ownership_structure_notes', label: 'Who owns and controls the company?', type: 'longtext', required: true, dataRole: 'OWNERSHIP_STRUCTURE',
          help: 'Describe the chain of ownership in plain words. For example: Company A is fully owned by Company B, which is owned by Person X (60%) and Person Y (40%). Mention anyone who controls the company without owning shares.' },
      ],
    },
  ],
  documentCategories: docCategories(true),
};

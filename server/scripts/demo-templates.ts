import type { FieldDef, SectionDef, TemplateDefinition } from '../src/modules/m01-cdd/template.ts';
import { DIAL_CODES, dialLabel } from '../src/platform/dial-codes.ts';

/**
 * The standard CDD forms for an individual and for a company. They are the starting point for a firm: the Master Configurer can
 * change them in the form builder, and every change is published as a new version (records keep the version they were filled in on).
 */

const PURPOSE_HELP = 'In plain words: why they came to the firm, what they want to buy, sell or arrange, roughly how often, and how they will pay. '
  + 'For example: buying one apartment to live in, paid from savings.';

const incomeSources = [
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
    { id: 'business_sector', label: 'Company Type', type: 'select', required: true,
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
  { id: 'origin_bank', label: 'Name of the bank the money comes from', type: 'text', required: false, maxLength: 120, riskRole: 'ORIGIN_BANK',
    help: 'Leave empty if there is no bank (for example cash). The bank is checked against the list of sanctioned banks.' },
  { id: 'origin_country', label: 'Country the money comes from', type: 'country', required: false, riskRole: 'ORIGIN_COUNTRY' },
  { id: 'sanctioned_region', label: 'Does the dealing involve the sanctioned areas of Ukraine (Crimea, Donetsk, Luhansk and similar)?', type: 'yesno', required: true, riskRole: 'SANCTIONED_REGION' },
];

const riskQuestions = (pepLabel: string): FieldDef[] => [
  { id: 'sanctioned_flows', label: 'Does the customer earn money from, or send money to, a sanctioned country?', type: 'yesno', required: true, riskRole: 'SANCTIONED_FLOWS',
    help: 'Sanctioned countries are those on the firm sanctioned-country list (set by the Master Configurer). Answer Yes if any income comes from, or any payment goes to, such a country.' },
  { id: 'cash_use', label: 'Will the customer pay any part of the amount in cash?', type: 'yesno', required: true, riskRole: 'CASH_USE' },
  { id: 'pep_declared', label: pepLabel, type: 'yesno', required: true, riskRole: 'PEP', help: 'Self-declaration recorded by the maker.' },
];

const yes = (id: string, label: string, extra: Partial<FieldDef> = {}): FieldDef => ({ id, label, type: 'yesno', required: false, checkbox: true, ...extra });
const idOptions = [{ value: 'aadhaar', label: 'Aadhaar card' }, { value: 'driving_licence', label: 'Driving licence' }, { value: 'voter_id', label: 'Voter ID' }, { value: 'tax_card', label: 'Tax card' }, { value: 'other', label: 'Other ID' }];

/** One entry per nationality the customer holds, each with its passport, national ID and tax number. */
const nationalitiesSection = (): SectionDef => ({
  id: 'nationalities', title: 'Nationality', group: 'Personal details', repeatable: true, minItems: 1, maxItems: 8, addLabel: 'Add nationality',
  fields: [
    { id: 'nationality', label: 'Nationality', type: 'country', required: true, riskRole: 'HOLDER_NATIONALITY' },
    { id: 'passport_number', label: 'Passport number', type: 'text', required: false, maxLength: 20, dataRole: 'PASSPORT_NUMBER' },
    { id: 'passport_issue_date', label: 'Passport issue date', type: 'date', required: false, noFuture: true, dataRole: 'PASSPORT_ISSUE_DATE' },
    { id: 'passport_expiry_date', label: 'Passport expiry date', type: 'date', required: false, dataRole: 'PASSPORT_EXPIRY_DATE' },
    yes('passport_expiry_na', 'Does not apply', { beside: 'passport_expiry_date' }),
    { id: 'national_id_number', label: 'National ID (no dashes)', type: 'text', required: false, maxLength: 30, dataRole: 'NATIONAL_ID_NUMBER' },
    { id: 'national_id_issue_date', label: 'National ID issue date', type: 'date', required: false, noFuture: true, dataRole: 'NATIONAL_ID_ISSUE_DATE' },
    { id: 'national_id_expiry_date', label: 'National ID expiry date', type: 'date', required: false, dataRole: 'NATIONAL_ID_EXPIRY_DATE' },
    yes('national_id_expiry_na', 'Does not apply', { beside: 'national_id_expiry_date' }),
    { id: 'tax_id', label: 'Tax Identification Number', type: 'text', required: true, maxLength: 40, requiredUnless: 'tax_na' },
    yes('tax_na', 'Does not apply', { beside: 'tax_id' }),
  ],
});
const otherIdsSection = (): SectionDef => ({
  id: 'other_ids', title: 'Additional IDs (for example Aadhaar card or driving licence)', group: 'Personal details', repeatable: true, minItems: 0, maxItems: 10, addLabel: 'Add another ID',
  fields: [
    { id: 'id_country', label: 'Country that issued the ID', type: 'country', required: true },
    { id: 'id_type', label: 'Type of ID', type: 'select', required: true, options: idOptions },
    { id: 'id_number', label: 'ID number (no dashes)', type: 'text', required: true, maxLength: 40 },
    { id: 'id_issue_date', label: 'Issue date', type: 'date', required: false, noFuture: true },
    { id: 'id_expiry_date', label: 'Expiry date', type: 'date', required: false },
    yes('id_expiry_na', 'Does not apply', { beside: 'id_expiry_date' }),
  ],
});
const residencySection = (): SectionDef => ({
  id: 'residency', title: 'Residency', repeatable: false,
  fields: [
    { id: 'residence_type', label: 'Residence type', type: 'select', required: true, options: [{ value: 'permanent_resident', label: 'Permanent resident' }, { value: 'expat', label: 'Expat' }] },
    { id: 'country_of_residence', label: 'Country of residence', type: 'country', required: true, riskRole: 'RESIDENCE_COUNTRY' },
    { id: 'visa_issue_date', label: 'Visa issue date', type: 'date', required: true, noFuture: true, showIf: { fieldId: 'residence_type', equals: 'expat' } },
    { id: 'visa_expiry_date', label: 'Visa expiry date', type: 'date', required: true, requiredUnless: 'visa_expiry_na', showIf: { fieldId: 'residence_type', equals: 'expat' } },
    yes('visa_expiry_na', 'Does not apply', { beside: 'visa_expiry_date', showIf: { fieldId: 'residence_type', equals: 'expat' } }),
    { id: 'resident_id_number', label: 'National ID (no dashes)', type: 'text', required: false, maxLength: 30, dataRole: 'RESIDENT_ID_NUMBER', showIf: { fieldId: 'residence_type', equals: 'expat' } },
  ],
});
const phonesSection = (group: string): SectionDef => ({
  id: 'phones', title: 'Phone numbers', group, repeatable: true, minItems: 0, maxItems: 5, addLabel: 'Add another phone number',
  fields: [
    { id: 'phone_code', label: 'Country code', type: 'select', required: true, dataRole: 'PHONE_CODE', options: DIAL_CODES.map((c) => ({ value: c, label: dialLabel(c) })) },
    { id: 'phone_number', label: 'Phone number', type: 'text', required: true, maxLength: 20, dataRole: 'PHONE_NUMBER' },
    yes('phone_primary', 'Primary number', { onlyOne: true }),
  ],
});
const taxReportingSection = (): SectionDef => ({
  id: 'tax_reporting', title: 'Tax reporting', repeatable: false,
  fields: [
    yes('fatca_obtained', 'FATCA form obtained', { required: true, mustTick: true }),
    yes('crs_obtained', 'CRS form obtained', { required: true, mustTick: true }),
  ],
});
const sub = (subsection: string, fields: FieldDef[]): FieldDef[] => fields.map((f) => ({ ...f, subsection }));
const contactSection = (emailLabel: string): SectionDef => ({
  id: 'contact', title: 'Contact details', group: 'Contact details', repeatable: false,
  fields: [
    { id: 'email', label: emailLabel, type: 'email', required: false, dataRole: 'EMAIL' },
    ...sub('Residential address', addressFields('', 'Address line')),
    ...sub('Correspondence address', [
      yes('corr_same', 'Same as residential address', { beside: 'Correspondence address' }),
      ...addressFields('corr_', 'Address line').map(({ dataRole: _drop, ...f }): FieldDef => ({ ...f, required: !(f.id.endsWith('line2') || f.id.endsWith('state')), showIf: { fieldId: 'corr_same', equals: 'false' } })),
    ]),
  ],
});

/** A document belongs to the customer or to a related party. At least one customer document is needed to submit. */
const docCategories = () => [
  { id: 'customer', label: 'Customer', required: true },
  { id: 'related_party', label: 'Related Party', required: false },
];

export const DEMO_INDIVIDUAL: TemplateDefinition = {
  sections: [
    { id: 'business', title: 'Company Type', repeatable: false, fields: businessSector() },
    {
      id: 'identity', title: 'Personal details', group: 'Personal details', repeatable: false,
      fields: [
        { id: 'full_name', label: 'Full legal name (as in the passport)', type: 'text', required: true, showInList: true, maxLength: 200, dataRole: 'FULL_NAME' },
        { id: 'date_of_birth', label: 'Date of birth', type: 'date', required: true, noFuture: true, dataRole: 'DATE_OF_BIRTH' },
        { id: 'place_of_birth', label: 'Place of birth', type: 'text', required: false, maxLength: 120, dataRole: 'PLACE_OF_BIRTH' },
      ],
    },
    nationalitiesSection(),
    otherIdsSection(),
    residencySection(),
    phonesSection('Contact details'),
    contactSection('E-mail'),
    taxReportingSection(),
    {
      id: 'funds', title: 'Occupation and source of funds', group: 'Occupation and source of funds', repeatable: false,
      fields: [
        { id: 'occupation', label: 'Occupation', type: 'text', required: true, dataRole: 'OCCUPATION' },
        { id: 'income_type', label: 'Is the customer salaried or self-employed?', type: 'select', required: true, riskRole: 'INCOME_TYPE', options: [
          { value: 'salaried', label: 'Salaried (employed by someone else)' }, { value: 'self_employed', label: 'Self-employed (own business or professional practice)' } ] },
        { id: 'employer', label: 'Employer / business name', type: 'text', required: false },
        { id: 'nature_of_business', label: 'Nature of business (for self-employed)', type: 'longtext', required: true, showIf: { fieldId: 'income_type', equals: 'self_employed' },
          help: 'What the business does, who its customers are and how long it has been running.' },
        { id: 'annual_income_currency', label: 'Currency of income and wealth', type: 'currency', required: true, currencyDefault: 'FIRM',
          help: 'Starts as the currency of the country your firm is in. Change it if the customer earns in another currency.' },
        { id: 'monthly_salary', label: 'Monthly salary', type: 'number', required: false, min: 0, format: 'amount', currencyFieldId: 'annual_income_currency',
          help: 'Leave empty if the customer has no salary. Other income goes under "Additional sources of income".' },
        { id: 'estimated_wealth', label: 'Estimated wealth', type: 'number', required: true, min: 0, format: 'amount', currencyFieldId: 'annual_income_currency',
          help: 'The customer\'s total wealth: savings, property, investments and business interests, less debts. Your best estimate, in the currency chosen above.' },
        { id: 'source_of_wealth', label: 'Source of wealth', type: 'longtext', required: true,
          help: 'How the customer built up their overall wealth, not just the money for this deal. For example: 20 years running a family trading business, sale of a property, inheritance.' },
        { id: 'expected_annual_activity', label: 'Expected value of dealings per year (AED)', type: 'number', required: false, min: 0, format: 'amount',
          help: 'Your best estimate of the total amount the customer will transact through the firm in a year.' },
      ],
    },
    {
      id: 'income_sources', title: 'Additional sources of income', group: 'Occupation and source of funds', repeatable: true, minItems: 0, maxItems: 12,
      fields: [
        { id: 'income_source', label: 'Source of income', type: 'select', required: true, options: incomeSources },
        { id: 'income_amount', label: 'Annual amount', type: 'number', required: true, min: 0, format: 'amount', currencyFrom: { sectionId: 'funds', fieldId: 'annual_income_currency' } },
      ],
    },
    {
      id: 'income_total', title: 'Annual income', group: 'Occupation and source of funds', repeatable: false,
      fields: [
        { id: 'annual_income', label: 'Annual income (monthly salary x 12, plus the additional sources)', type: 'number', required: false, min: 0, format: 'amount', usdEquivalent: true,
          currencyFrom: { sectionId: 'funds', fieldId: 'annual_income_currency' },
          sumOf: { sectionId: 'income_sources', fieldId: 'income_amount', plus: { sectionId: 'funds', fieldId: 'monthly_salary', times: 12 } },
          help: 'Calculated for you.' },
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
  documentCategories: docCategories(),
};

export const DEMO_COMPANY: TemplateDefinition = {
  sections: [
    { id: 'business', title: 'Company Type', repeatable: false, fields: businessSector() },
    {
      id: 'company', title: 'Company details', group: 'Company details', repeatable: false,
      fields: [
        { id: 'legal_name', label: 'Legal name', type: 'text', required: true, showInList: true, maxLength: 200, dataRole: 'COMPANY_NAME' },
        { id: 'trade_licence_number', label: 'Trade licence / registration number', type: 'text', required: true, maxLength: 60, dataRole: 'LICENCE_NUMBER' },
        { id: 'country_of_incorporation', label: 'Country of incorporation', type: 'country', required: true, riskRole: 'NATIONALITY' },
        { id: 'country_of_operation', label: 'Country the company mainly operates from', type: 'country', required: true, riskRole: 'RESIDENCE_COUNTRY' },
        { id: 'incorporation_date', label: 'Date of incorporation', type: 'date', required: false, noFuture: true, dataRole: 'INCORPORATION_DATE' },
        ...sub('Registered address', addressFields('registered_', 'Address line')),
        { id: 'business_activity', label: 'Nature of business', type: 'longtext', required: true, dataRole: 'BUSINESS_ACTIVITY' },
        { id: 'ubo_experience', label: 'Experience of the UBOs', type: 'longtext', required: false, help: 'The relevant business and professional experience of the ultimate beneficial owners, in plain words.' },
        { id: 'tax_id', label: 'Tax Identification Number', type: 'text', required: true, maxLength: 40, requiredUnless: 'tax_na' },
        yes('tax_na', 'Does not apply', { beside: 'tax_id' }),
        { id: 'contact_email', label: 'Contact e-mail', type: 'email', required: false, dataRole: 'EMAIL' },
      ],
    },
    phonesSection('Company details'),
    taxReportingSection(),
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
        { id: 'second_nationality', label: 'Second nationality (if dual national)', type: 'country', required: false },
        { id: 'residence_type', label: 'Residence type', type: 'select', required: false, options: [{ value: 'permanent_resident', label: 'Permanent resident' }, { value: 'expat', label: 'Expat' }] },
        { id: 'visa_issue_date', label: 'Visa issue date', type: 'date', required: false, noFuture: true, showIf: { fieldId: 'residence_type', equals: 'expat' } },
        { id: 'visa_expiry_date', label: 'Visa expiry date', type: 'date', required: false, showIf: { fieldId: 'residence_type', equals: 'expat' } },
        yes('visa_expiry_na', 'Does not apply', { beside: 'visa_expiry_date', showIf: { fieldId: 'residence_type', equals: 'expat' } }),
        { id: 'date_of_birth', label: 'Date of birth', type: 'date', required: false, noFuture: true },
        { id: 'id_number', label: 'Passport or National ID (no dashes)', type: 'text', required: false, maxLength: 50 },
        { id: 'tax_id', label: 'Tax Identification Number', type: 'text', required: true, maxLength: 40, requiredUnless: 'tax_na' },
        yes('tax_na', 'Does not apply', { beside: 'tax_id' }),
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
  documentCategories: docCategories(),
};

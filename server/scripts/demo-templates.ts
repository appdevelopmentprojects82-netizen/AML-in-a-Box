import type { TemplateDefinition } from '../src/modules/m01-cdd/template.ts';

/**
 * SYNTHETIC DEMO TEMPLATES, shipped with the owner's explicit permission (docs/DECISIONS.md, D-04).
 * They exist to exercise the form builder and workflow. They are NOT a regulator-certified or
 * legally reviewed CDD questionnaire and must be replaced before any real use.
 */

const PURPOSE_HELP = 'In plain words: why they came to the firm, what they want to buy, sell or arrange, roughly how often, and how they will pay. '
  + 'For example: buying one apartment to live in, paid from savings.';
const EXTRA_CHECKS_HELP = 'For example: asked for bank statements, searched public records, asked the customer where the money came from. '
  + 'Say what each check showed.';

const sourceOfFunds = [
  { value: 'salary', label: 'Salary / employment' },
  { value: 'business', label: 'Business income' },
  { value: 'investment', label: 'Investments' },
  { value: 'inheritance', label: 'Inheritance / gift' },
  { value: 'other', label: 'Other (describe)' },
];

export const DEMO_INDIVIDUAL: TemplateDefinition = {
  sections: [
    {
      id: 'identity', title: 'Personal details', repeatable: false,
      fields: [
        { id: 'full_name', label: 'Full legal name', type: 'text', required: true, showInList: true, maxLength: 200 },
        { id: 'date_of_birth', label: 'Date of birth', type: 'date', required: true, noFuture: true },
        { id: 'nationality', label: 'Nationality', type: 'country', required: true, riskRole: 'NATIONALITY' },
        { id: 'second_nationality', label: 'Second nationality (only if the customer holds two)', type: 'country', required: false, riskRole: 'SECOND_NATIONALITY' },
        { id: 'country_of_residence', label: 'Country of residence', type: 'country', required: true, riskRole: 'RESIDENCE_COUNTRY' },
        { id: 'id_type', label: 'Identity document type', type: 'select', required: true, options: [
          { value: 'passport', label: 'Passport' }, { value: 'emirates_id', label: 'Emirates ID' }, { value: 'other', label: 'Other government ID' } ] },
        { id: 'id_number', label: 'Identity document number', type: 'text', required: true, maxLength: 50, help: 'Demo: use made-up numbers only.' },
        { id: 'id_expiry', label: 'Identity document expiry date', type: 'date', required: false },
        { id: 'email', label: 'E-mail', type: 'email', required: false },
        { id: 'phone', label: 'Phone', type: 'text', required: false, maxLength: 30 },
        { id: 'residential_address', label: 'Residential address', type: 'longtext', required: true, maxLength: 500 },
      ],
    },
    {
      id: 'funds', title: 'Occupation and source of funds', repeatable: false,
      fields: [
        { id: 'occupation', label: 'Occupation', type: 'text', required: true },
        { id: 'income_type', label: 'Is the customer salaried or self-employed?', type: 'select', required: true, riskRole: 'INCOME_TYPE', options: [
          { value: 'salaried', label: 'Salaried (employed by someone else)' }, { value: 'self_employed', label: 'Self-employed (own business or professional practice)' } ] },
        { id: 'employer', label: 'Employer / business name', type: 'text', required: false },
        { id: 'source_of_funds', label: 'Source of funds', type: 'select', required: true, options: sourceOfFunds },
        { id: 'source_of_funds_detail', label: 'Source of funds details', type: 'longtext', required: false },
        { id: 'expected_annual_activity', label: 'Expected value of dealings per year (AED)', type: 'number', required: false, min: 0, format: 'amount',
          help: 'Your best estimate of the total amount the customer will transact through the firm in a year.' },
      ],
    },
    {
      id: 'relationship', title: 'Why the customer is dealing with us', repeatable: false,
      fields: [
        { id: 'purpose', label: 'What does the customer want from us, and what do they plan to do?', type: 'longtext', required: true,
          help: PURPOSE_HELP },
        { id: 'services', label: 'Services requested', type: 'multiselect', required: false, options: [
          { value: 'purchase', label: 'Property purchase' }, { value: 'sale', label: 'Property sale' }, { value: 'lease', label: 'Lease' } ] },
        { id: 'pep_declared', label: 'Customer declares being a politically exposed person', type: 'yesno', required: true, riskRole: 'PEP',
          help: 'Self-declaration recorded by the maker. No PEP screening is performed by this system.' },
      ],
    },
    {
      id: 'risk_questions', title: 'Risk questions (answer for the risk assessment)', repeatable: false,
      fields: [
        { id: 'sanctioned_flows', label: 'Does the customer earn money from, or send money to, a sanctioned country?', type: 'yesno', required: true, riskRole: 'SANCTIONED_FLOWS',
          help: 'Sanctioned countries are those on the firm sanctioned-country list (set by the Master Configurer). Answer Yes if any income comes from, or any payment goes to, such a country.' },
        { id: 'adverse_news', label: 'Is there adverse news about the customer?', type: 'yesno', required: true, riskRole: 'ADVERSE_NEWS',
          help: 'Negative media about crime, fraud, corruption or sanctions found in your own searches. No adverse-media screening is performed by this system.' },
        { id: 'cash_use', label: 'Will the customer pay any part of the amount in cash?', type: 'yesno', required: true, riskRole: 'CASH_USE' },
      ],
    },
    {
      id: 'edd', title: 'Extra checks for higher-risk customers (fill in only if your firm\'s policy asks for it)', repeatable: false,
      fields: [
        { id: 'source_of_wealth', label: 'How did the customer build up their overall wealth?', type: 'longtext', required: false,
          help: 'Their wealth as a whole, not just the money for this deal. For example: 20 years running a family trading business, sale of a property, inheritance.' },
        { id: 'edd_notes', label: 'What extra checks did you carry out, and what did you find?', type: 'longtext', required: false,
          help: EXTRA_CHECKS_HELP },
      ],
    },
  ],
  documentCategories: [
    { id: 'identity_document', label: 'Identity document', required: true },
    { id: 'proof_of_address', label: 'Proof of address', required: true },
    { id: 'source_of_funds_evidence', label: 'Source of funds evidence', required: false },
    { id: 'other', label: 'Other', required: false },
  ],
};

export const DEMO_COMPANY: TemplateDefinition = {
  sections: [
    {
      id: 'company', title: 'Company details', repeatable: false,
      fields: [
        { id: 'legal_name', label: 'Legal name', type: 'text', required: true, showInList: true, maxLength: 200 },
        { id: 'trade_licence_number', label: 'Trade licence / registration number', type: 'text', required: true, maxLength: 60 },
        { id: 'country_of_incorporation', label: 'Country of incorporation', type: 'country', required: true, riskRole: 'NATIONALITY' },
        { id: 'country_of_operation', label: 'Country the company mainly operates from', type: 'country', required: true, riskRole: 'RESIDENCE_COUNTRY' },
        { id: 'incorporation_date', label: 'Date of incorporation', type: 'date', required: false, noFuture: true },
        { id: 'registered_address', label: 'Registered address', type: 'longtext', required: true, maxLength: 500 },
        { id: 'business_activity', label: 'Nature of business', type: 'longtext', required: true },
        { id: 'contact_email', label: 'Contact e-mail', type: 'email', required: false },
      ],
    },
    {
      id: 'related_parties', title: 'Related parties (beneficial owners, shareholders, directors, signatories)', repeatable: true, minItems: 1, maxItems: 20,
      fields: [
        { id: 'party_name', label: 'Full name', type: 'text', required: true, maxLength: 200 },
        { id: 'party_role', label: 'Role', type: 'select', required: true, options: [
          { value: 'ubo', label: 'Beneficial owner' }, { value: 'shareholder', label: 'Shareholder' },
          { value: 'director', label: 'Director' }, { value: 'signatory', label: 'Authorised signatory' } ] },
        { id: 'ownership_percent', label: 'Ownership %', type: 'number', required: false, min: 0, max: 100 },
        { id: 'nationality', label: 'Nationality', type: 'country', required: true },
        { id: 'date_of_birth', label: 'Date of birth', type: 'date', required: false, noFuture: true },
        { id: 'id_number', label: 'Identity document number', type: 'text', required: false, maxLength: 50 },
      ],
    },
    {
      id: 'relationship', title: 'Why the customer is dealing with us', repeatable: false,
      fields: [
        { id: 'purpose', label: 'What does the customer want from us, and what do they plan to do?', type: 'longtext', required: true,
          help: PURPOSE_HELP },
        { id: 'source_of_funds', label: 'Source of funds', type: 'select', required: true, options: sourceOfFunds },
        { id: 'expected_annual_activity', label: 'Expected value of dealings per year (AED)', type: 'number', required: false, min: 0, format: 'amount',
          help: 'Your best estimate of the total amount the customer will transact through the firm in a year.' },
      ],
    },
    {
      id: 'risk_questions', title: 'Risk questions (answer for the risk assessment)', repeatable: false,
      fields: [
        { id: 'sanctioned_flows', label: 'Does the customer earn money from, or send money to, a sanctioned country?', type: 'yesno', required: true, riskRole: 'SANCTIONED_FLOWS',
          help: 'Sanctioned countries are those on the firm sanctioned-country list (set by the Master Configurer). Answer Yes if any income comes from, or any payment goes to, such a country.' },
        { id: 'adverse_news', label: 'Is there adverse news about the customer?', type: 'yesno', required: true, riskRole: 'ADVERSE_NEWS',
          help: 'Negative media about crime, fraud, corruption or sanctions found in your own searches. No adverse-media screening is performed by this system.' },
        { id: 'cash_use', label: 'Will the customer pay any part of the amount in cash?', type: 'yesno', required: true, riskRole: 'CASH_USE' },
        { id: 'pep_declared', label: 'Is any owner, director or signatory a politically exposed person?', type: 'yesno', required: true, riskRole: 'PEP' },
      ],
    },
    {
      id: 'edd', title: 'Extra checks for higher-risk customers (fill in only if your firm\'s policy asks for it)', repeatable: false,
      fields: [
        { id: 'ownership_structure_notes', label: 'Who owns and controls the company?', type: 'longtext', required: false,
          help: 'Describe the chain of ownership in plain words. For example: Company A is fully owned by Company B, which is owned by Person X (60%) and Person Y (40%). Mention anyone who controls the company without owning shares.' },
        { id: 'edd_notes', label: 'What extra checks did you carry out, and what did you find?', type: 'longtext', required: false,
          help: EXTRA_CHECKS_HELP },
      ],
    },
  ],
  documentCategories: [
    { id: 'trade_licence', label: 'Trade licence', required: true },
    { id: 'constitutional_documents', label: 'Constitutional documents', required: true },
    { id: 'related_party_id', label: 'Related-party identity document', required: true },
    { id: 'ownership_evidence', label: 'Ownership evidence', required: false },
    { id: 'other', label: 'Other', required: false },
  ],
};

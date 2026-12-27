/**
 * Search keywords for public-domain adverse-media screening. One screening makes exactly four searches (one credit each):
 * three Google News searches (NEWS_TERMS) and one web search (GENERAL_QUERY). Only the name and these keywords are ever
 * searched; every other detail goes to the model, which uses it to filter out namesakes.
 *
 * Google ignores words after about 32 and the name counts, so do not add keywords to these strings.
 */
const or = (...k: string[]) => k.map((x) => `"${x}"`).join(' OR ');

export const NEWS_TERMS = [
  or('money laundering', 'money mule', 'shell company', 'front company', 'hawala', 'illicit funds', 'dirty money', 'offshore accounts', 'Panama Papers', 'Pandora Papers'),
  or('fraud', 'Ponzi', 'pyramid scheme', 'forgery', 'insider trading', 'manipulation', 'misappropriation', 'cheating', 'scam', 'embezzlement', 'tax evasion', 'bribe', 'bribery'),
  or('corruption', 'conflict of interest', 'allegations', 'investigation', 'court case', 'wanted', 'convicted', 'arrest', 'charged', 'extradited', 'fugitive', 'red notice'),
];

export const GENERAL_QUERY = or('sanctions', 'asset freeze', 'frozen assets', 'seized', 'Iran', 'Russia', 'Belarus', 'Syria', 'Sudan', 'North Korea', 'Cuba', 'customs data');

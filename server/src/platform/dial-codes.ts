/**
 * International dialling codes offered when entering a phone number, each with the country (or countries) that use it,
 * for example "+971 United Arab Emirates". The stored value is the code only, without the plus sign.
 */
const NAMES: Record<string, string> = {
  '971': 'United Arab Emirates', '44': 'United Kingdom', '1': 'United States / Canada', '91': 'India', '92': 'Pakistan', '966': 'Saudi Arabia', '974': 'Qatar', '973': 'Bahrain', '968': 'Oman',
  '965': 'Kuwait', '962': 'Jordan', '961': 'Lebanon', '20': 'Egypt', '90': 'Türkiye', '98': 'Iran', '964': 'Iraq', '963': 'Syria', '249': 'Sudan', '218': 'Libya', '216': 'Tunisia', '213': 'Algeria',
  '212': 'Morocco', '7': 'Russia / Kazakhstan', '375': 'Belarus', '380': 'Ukraine', '86': 'China', '852': 'Hong Kong', '853': 'Macao', '81': 'Japan', '82': 'South Korea', '850': 'North Korea',
  '65': 'Singapore', '60': 'Malaysia', '62': 'Indonesia', '63': 'Philippines', '66': 'Thailand', '84': 'Vietnam', '855': 'Cambodia', '856': 'Laos', '95': 'Myanmar', '880': 'Bangladesh',
  '94': 'Sri Lanka', '977': 'Nepal', '975': 'Bhutan', '960': 'Maldives', '93': 'Afghanistan', '61': 'Australia', '64': 'New Zealand', '679': 'Fiji', '27': 'South Africa', '234': 'Nigeria',
  '254': 'Kenya', '255': 'Tanzania', '256': 'Uganda', '233': 'Ghana', '225': 'Côte d\'Ivoire', '221': 'Senegal', '237': 'Cameroon', '243': 'DR Congo', '251': 'Ethiopia', '244': 'Angola',
  '258': 'Mozambique', '260': 'Zambia', '263': 'Zimbabwe', '264': 'Namibia', '267': 'Botswana', '33': 'France', '49': 'Germany', '39': 'Italy', '34': 'Spain', '351': 'Portugal', '31': 'Netherlands',
  '32': 'Belgium', '352': 'Luxembourg', '41': 'Switzerland', '43': 'Austria', '45': 'Denmark', '46': 'Sweden', '47': 'Norway', '358': 'Finland', '354': 'Iceland', '353': 'Ireland', '48': 'Poland',
  '420': 'Czechia', '421': 'Slovakia', '36': 'Hungary', '40': 'Romania', '359': 'Bulgaria', '30': 'Greece', '357': 'Cyprus', '356': 'Malta', '385': 'Croatia', '386': 'Slovenia', '381': 'Serbia',
  '387': 'Bosnia and Herzegovina', '389': 'North Macedonia', '355': 'Albania', '373': 'Moldova', '374': 'Armenia', '995': 'Georgia', '994': 'Azerbaijan', '998': 'Uzbekistan', '996': 'Kyrgyzstan',
  '992': 'Tajikistan', '993': 'Turkmenistan', '77': 'Kazakhstan', '52': 'Mexico', '54': 'Argentina', '55': 'Brazil', '56': 'Chile', '57': 'Colombia', '58': 'Venezuela', '51': 'Peru', '593': 'Ecuador',
  '591': 'Bolivia', '595': 'Paraguay', '598': 'Uruguay', '507': 'Panama', '506': 'Costa Rica', '503': 'El Salvador', '502': 'Guatemala', '504': 'Honduras', '505': 'Nicaragua', '53': 'Cuba',
  '509': 'Haiti', '592': 'Guyana', '597': 'Suriname', '1809': 'Dominican Republic', '1876': 'Jamaica', '1868': 'Trinidad and Tobago',
};
/** The UAE first, then the rest by country name. */
export const DIAL_CODES: string[] = Object.keys(NAMES).sort((a, b) => (a === '971' ? -1 : b === '971' ? 1 : NAMES[a].localeCompare(NAMES[b])));
/** The text shown in the drop-down: the code and the country, for example "+971 United Arab Emirates". */
export const dialLabel = (code: string): string => `+${code} ${NAMES[code] ?? ''}`.trim();

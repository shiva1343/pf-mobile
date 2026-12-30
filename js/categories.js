// Default categories and keyword rules. Pure module (used by tests too).

export const DEFAULT_CATEGORIES = [
  { id: 'food', name: 'Food & dining', color: '#C2410C' },
  { id: 'groceries', name: 'Groceries', color: '#4D7C0F' },
  { id: 'shopping', name: 'Shopping', color: '#A21CAF' },
  { id: 'transport', name: 'Transport & fuel', color: '#0369A1' },
  { id: 'bills', name: 'Bills & recharges', color: '#B45309' },
  { id: 'subscriptions', name: 'Subscriptions', color: '#6D28D9' },
  { id: 'health', name: 'Health', color: '#BE123C' },
  { id: 'entertainment', name: 'Entertainment', color: '#DB2777' },
  { id: 'travel', name: 'Travel', color: '#0F766E' },
  { id: 'rent', name: 'Rent & home', color: '#78350F' },
  { id: 'education', name: 'Education', color: '#1D4ED8' },
  { id: 'cash', name: 'Cash', color: '#57534E' },
  { id: 'investments', name: 'Investments', color: '#15803D' },
  { id: 'income', name: 'Income', color: '#166534', income: true },
  { id: 'transfer', name: 'Transfers (not counted)', color: '#64748B', excluded: true },
  { id: 'other', name: 'Other', color: '#6B7280' },
];

// [category, regex over merchant + message text]
export const DEFAULT_RULES = [
  ['transfer', /\b(credit card (bill )?payment|payment (of .* )?(has been )?received towards|cc payment|bill ?desk.*card|to self|own account|self transfer)\b/i],
  ['income', /\b(salary|sal cr|payroll|interest (credited|paid)|dividend)\b/i],
  ['food', /\b(swiggy(?! instamart)|zomato|dominos|domino's|pizza|mcdonald|kfc|burger|starbucks|cafe|coffee|chai|restaurant|eatsure|dunzo daily|haldiram|biryani|bakery)\b/i],
  ['groceries', /\b(bigbasket|big basket|blinkit|zepto|instamart|dmart|d-mart|more retail|reliance fresh|jiomart|grofers|nature'?s basket|ratnadeep|kirana|supermarket)\b/i],
  ['shopping', /\b(amazon(?! pay balance)|flipkart|myntra|ajio|nykaa|meesho|croma|reliance digital|decathlon|ikea|tata cliq|lenskart|shoppers stop|westside|lifestyle)\b/i],
  ['transport', /\b(uber|ola|rapido|namma yatri|metro|irctc|redbus|fastag|petrol|fuel|hpcl|bpcl|indian oil|iocl|shell|parking|blusmart)\b/i],
  ['bills', /\b(airtel|jio|vodafone|vi prepaid|bsnl|bescom|tata power|adani electricity|electricity|water bill|gas bill|indane|bharat gas|broadband|act fibernet|recharge|bbps|dth|tata play)\b/i],
  ['subscriptions', /\b(netflix|spotify|hotstar|prime video|youtube premium|apple\.com|google play|icloud|jiocinema|sonyliv|zee5|audible|chatgpt|openai)\b/i],
  ['health', /\b(apollo|pharmeasy|1mg|netmeds|medplus|pharmacy|hospital|clinic|diagnostic|practo|cult\.?fit|gym)\b/i],
  ['entertainment', /\b(bookmyshow|pvr|inox|cinepolis|steam|playstation|district)\b/i],
  ['travel', /\b(makemytrip|goibibo|cleartrip|indigo|air india|vistara|akasa|oyo|airbnb|booking\.com|agoda|ixigo)\b/i],
  ['rent', /\b(rent|nobroker|housing\.com|maintenance|society)\b/i],
  ['education', /\b(school|college|university|udemy|coursera|byju|unacademy|tuition|fees)\b/i],
  ['investments', /\b(zerodha|groww|upstox|kuvera|coin by zerodha|mutual fund|sip|nps|ppf|indmoney|smallcase)\b/i],
  ['cash', /\b(atm|cash withdrawal)\b/i],
];

/**
 * Pick a category. User rules ({match, category}) win over defaults; match is a
 * case-insensitive substring of the merchant.
 */
export function categorize(txn, userRules = []) {
  const merchant = (txn.merchant || '').toLowerCase();
  for (const r of userRules) {
    if (r.match && merchant && merchant.includes(r.match.toLowerCase())) return r.category;
  }
  const hay = `${txn.merchant || ''} ${txn.raw || ''} ${txn.note || ''}`;
  for (const [cat, re] of DEFAULT_RULES) {
    if (cat === 'income' && txn.type !== 'credit') continue;
    if (re.test(hay)) return cat;
  }
  if (txn.channel === 'atm') return 'cash';
  return txn.type === 'credit' ? 'income' : 'other';
}

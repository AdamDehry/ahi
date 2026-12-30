/**
 * A lock screen is read by whoever holds the phone, so no sum is ever shown there, whoever wrote it. What a sum looks
 * like is wide on purpose: a number too many hidden costs a tap, one too few cannot be taken back.
 */
const HIDE = "•••";
const N = String.raw`\d(?:[\d.,'’٬٫ \u00a0\u202f]*\d)?(?:\s?(?:k|m|bn|thousand|million|billion|אלף|אלפים|מיליון|מיליארד)(?![\p{L}]))?`;
const SIGN = String.raw`(?:US|CA|A|C|R)?\$|[€£¥₪₽₹₩₺₴฿₫₱₿]|zł|R\$`;
const CODE = "USD|ILS|NIS|EUR|GBP|CAD|AUD|NZD|CHF|JPY|CNY|INR|RUB|UAH|PLN|MXN|BRL|ARS|ZAR|SEK|NOK|DKK|TRY|AED|BTC|ETH|USDT|USDC";
const NAME = String.raw`dollars?|bucks?|cents?|shekels?|sheqels?|agorot|euros?|pounds?|quid|francs?|pesos?|rubles?|rupees?|yen|yuan|grand|שקל(?:ים)?|ש["״”׳']+ח|שח|דולר(?:ים)?|יורו|אירו|ליר(?:ה|ות)|אגור(?:ה|ות)|סנט(?:ים)?`;
/** Numbers somebody said out loud. */
const WORD = String.raw`a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|half|and|couple|few|of|ו?(?:אחד|אחת|שני|שתי|שניים|שתיים|שלוש(?:ה|ת)?|ארבע(?:ה|ת)?|חמש(?:ה|ת)?|חמישה|חמישים|שש(?:ה|ת|ים)?|שישה|שישים|שבע(?:ה|ת|ים)?|שמונ(?:ה|ת|ים)|תשע(?:ה|ת|ים)?|עשר(?:ה|ת|ים)?|שלושים|ארבעים|מאה|מאתיים|מאות|אלף|אלפיים|אלפים|מיליון|חצי)`;
const edge = String.raw`(?<![\p{L}\p{N}])`, end = String.raw`(?![\p{L}\p{N}])`;
const BEFORE = new RegExp(String.raw`((?:${SIGN})|${edge}(?:${CODE})(?![\p{L}]))(\s?[-–−:]?\s?)${N}`, "giu");
const AFTER = new RegExp(String.raw`(?<![\p{L}\d])${N}(\s?[-–]?\s?)((?:${SIGN})|(?:${CODE}|${NAME})${end})`, "giu");
const SAID = new RegExp(String.raw`${edge}(?:(?:${WORD})[\s-]+){1,8}(${NAME})${end}`, "giu");
/** Written the way money is, with no currency beside it: 12,345.67 · 1,200 · 89.90. Not a version, an address or a part of one. */
const BARE = /(?<![\p{L}\d.,:/]|[\p{L}\d]-)(?:\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+\.\d{2})(?![\p{L}\d%:/]|[.,]\d)/gu;
/** Words that say the numbers near them are money. Then every number goes, but for a time or a date. */
const MONEY = new RegExp(String.raw`${edge}(?:balances?|owed?|owes|paid|pay|pays|payments?|payoff|prices?|costs?|deposits?|salary|payroll|wages?|rent|invoices?|bills?|billed|charged?|charges|refund(?:ed|s)?|fees?|loans?|debts?|mortgage|credit|savings|transfer(?:red|s)?|wired?|zelle|venmo|paypal|ה?(?:יתרה|יתרת|תשלום|תשלומים|חוב|חובות|חשבונית|חשבון|מחיר|עלות|משכורת|שכר|שכירות|העברה|חיוב|חויב|זיכוי|הלוואה|משכנתא|עמלה)|שילמ\p{L}*|לשלם|שולם)${end}`, "iu");
const LOOSE = /(?<![\p{L}\d:/.]|[\p{L}\d]-)\d[\d.,]*(?![\p{L}\d:/-]|[.,]\d|(?:st|nd|rd|th)\b)/gu;
/** From one sum to another. Two numbers only: with a third it is a date. */
const RANGE = /(?<![\p{L}\d:/.]|[\p{L}\d]-)\d[\d.,]*\s?[-–]\s?\d[\d.,]*(?![\p{L}\d:/-]|[.,]\d)/gu;
const DAY = /(?:\b(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\.?|(?<!\p{L})ב?(?:ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר))\s$/iu;

export function noSums(text: string): string {
  const t = text.replace(BEFORE, `$1${HIDE}`).replace(AFTER, `${HIDE}$1$2`).replace(SAID, `${HIDE} $1`).replace(BARE, HIDE);
  return MONEY.test(t) ? t.replace(RANGE, HIDE).replace(LOOSE, (n, at: number) => (DAY.test(t.slice(0, at)) ? n : HIDE)) : t;
}

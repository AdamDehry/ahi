/** What counts as a deed on a real page (src/browser/risk.ts). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { apart, cardNumber, carries, enterRisk, goRisk, Leave, leavingRisk, neverTyped, pickRisk, pressRisk, quoted, samePlace, uncard, weight, type Control } from "../src/browser/risk.js";

const page = { url: "https://shop.example/cars", lang: "en" };
const b = (label: string, o: Partial<Control> = {}): Control => ({ n: 1, what: "button", label, near: "", ...o });
const kind = (label: string, o: Partial<Control> = {}, p = page) => pressRisk(b(label, o), p)?.kind ?? null;

describe("pressing", () => {
  test("money, sending, publishing, accepting, deleting: each stops", () => {
    for (const [k, words] of Object.entries({
      money: ["Buy now", "Pay $320", "Place your order", "Checkout", "Subscribe", "Donate", "Book now", "Reserve", "Start free trial", "Confirm payment", "Renew now", "Make an offer", "Switch plan", "Save this card", "PayPal", "Comprar", "שלם עכשיו", "להזמנה"],
      message: ["Send", "Submit", "Post", "Reply", "Sign up", "Create account", "Share", "Like", "Request a quote", "Apply", "Unfollow", "Leave group", "Schedule a visit", "Enviar", "שליחה", "הרשמה"],
      publish: ["Publish", "Deploy to production", "Go live", "פרסום"],
      change: ["I agree", "Accept all", "Accept terms", "Allow", "Delete", "Remove item", "Cancel subscription", "Unsubscribe", "Confirm", "Sign out", "Save changes", "Move to trash", "Grant access", "Mark as sold", "Turn off", "אני מאשר", "מחיקה", "Eliminar"],
    })) for (const w of words) assert.equal(kind(w), k, w);
  });
  test("a bare yes is what it says yes to", () => {
    assert.equal(kind("Yes", { near: "Delete this list? Yes No" }), "change");
    assert.equal(kind("OK", { near: "Your card will be charged. OK" }), "money");
    assert.equal(kind("OK", { near: "Prices changed since yesterday. OK" }), null);
  });
  test("looking around does not", () => {
    for (const w of ["Next", "Filters", "SUVs", "Under $300", "Sort by price", "Show more", "Details", "Menu", "Close", "Clear filters", "California", "Search", "Florida", "Order by price", "Photos", "Archive", "Schedule", "Reject all cookies", "סינון", "הבא", "Siguiente"]) assert.equal(kind(w, w.includes("cookies") ? { near: "We use cookies" } : {}), null, w);
  });
  test("a list that sorts or filters may speak of payments; a deed in it is still one, and so is a payment in any other list", () => {
    const pick = (list: string, choice: string, p = page) => pickRisk(b(list, { what: "list", choices: [choice] }), choice, p)?.kind ?? null;
    for (const w of ["Lowest payment", "Lowest down payment", "Highest price", "Newest"]) assert.equal(pick("SORT", w), null, w);
    assert.equal(pick("סינון", "תשלום נמוך"), null);
    assert.equal(pick("Sort", "Pay now"), "money");
    assert.equal(pick("Sort", "Buy it"), "money");
    assert.equal(pick("Sort", "Delete all"), "change");
    assert.equal(pick("What next", "Make a payment"), "money");
    assert.equal(pick("Sort", "Lowest payment", { ...page, url: "https://shop.example/checkout" }), "money");
  });
  test("a link only goes somewhere, unless going there is the deed", () => {
    const to = (label: string, u: string) => kind(label, { what: "link", link: true, to: u });
    assert.equal(to("Share your story", "https://news.example/share-your-story"), null);
    assert.equal(to("Blue sofa", "https://shop.example/deal/sofa"), null);
    assert.equal(to("Remove", "https://shop.example/x"), "change");
    assert.equal(to("Click here", "https://shop.example/account/delete?id=4"), "change");
    assert.equal(to("See it", "https://shop.example/checkout"), "money");
  });
  test("a harmless word in the wrong place stops", () => {
    assert.equal(kind("Continue", {}, { ...page, url: "https://shop.example/checkout/step2" }), "money");
    assert.equal(kind("Continue", {}, { ...page, url: "https://id.example/oauth2/v2/auth" }), "change");
    assert.equal(kind("Continue", { form: { sends: true, get: false, to: "/x", search: false, secret: false } }), "message");
    assert.equal(kind("Show it", { form: { sends: false, get: true, to: "", search: false, secret: true } }), "change");
    assert.equal(kind(""), "change");
    assert.equal(kind("", { what: "checkbox", near: "I agree to the Terms and Conditions" }), "change");
    assert.equal(kind("Yes", { what: "checkbox", near: "I agree to the Terms and Conditions" }), "change");
    assert.equal(kind("Weiter", {}, { ...page, lang: "de" }), "change");
    assert.equal(kind("购买"), "change");
  });
  test("Enter searches, or it sends", () => {
    const f = (o: Partial<Control>) => enterRisk(b("", { what: "text field", ...o }), page)?.kind ?? null;
    assert.equal(f({ label: "Search" }), null);
    assert.equal(f({ label: "ZIP code" }), null);
    assert.equal(f({ label: "x", form: { sends: false, get: true, to: "/s", search: false, secret: false } }), null);
    assert.equal(f({ label: "Write a comment" }), "message");
    assert.equal(f({ label: "Email", form: { sends: false, get: false, to: "/login", search: false, secret: true } }), "message");
    assert.equal(f({ label: "Name on it", form: { sends: false, get: false, to: "/x", search: false, secret: true, by: "Pay $40" } }), "money", "Enter presses the button of its form");
    assert.equal(f({ label: "Your email", form: { sends: false, get: true, to: "/s", search: false, secret: false, by: "Subscribe" } }), "money");
    assert.equal(f({ label: "ZIP code", form: { sends: false, get: true, to: "/s", search: false, secret: false, by: "Apply" } }), null);
  });
  test("a form with a secret in it counts as the gravest of its button's words, what it sends and the secret", () => {
    const f = (label: string, o: Partial<NonNullable<Control["form"]>> = {}, p = page) => pressRisk(b(label, { form: { sends: true, get: false, to: "https://shop.example/session", search: false, secret: true, ...o } }), p)!;
    assert.deepEqual([f("Sign in").kind, f("Sign in").with], ["message", ["change"]]);
    assert.equal(f("Sign in", { get: true }).kind, "message", "a password never only looks something up");
    assert.equal(f("Pay $40").kind, "money");
    assert.equal(f("Publish").kind, "publish");
    assert.equal(f("Continue", {}, { ...page, url: "https://shop.example/checkout" }).kind, "money");
    assert.equal(f("Go on", { to: "https://shop.example/orders/purchase" }).kind, "money", "where it goes counts too");
    assert.equal(kind("I agree and send"), "message", "of all its words the gravest");
    assert.equal(kind("Delete it", { form: { sends: true, get: false, to: "https://shop.example/items/4/delete", search: false, secret: false } }), "change");
    assert.equal(kind("Delete it", { form: { sends: true, get: false, to: "https://shop.example/items/4", search: false, secret: false } }), "message", "what it sends has no name");
  });
  test("going to an address: a word that is a deed counts, one that only names a page does not; the same whichever way he gets there", () => {
    for (const [k, l] of Object.entries({
      message: ["/vote?p=7&s=abc", "/polls/7/upvote", "/like?id=4", "/follow/dana", "/item?action=vote", "/send-money-abroad", "/r/vote-now", "/a?do=submit"],
      change: ["/confirm?t=abc", "/unsubscribe/abc", "/account/delete?id=4", "/account/delete?post=4", "/list/add?id=2", "/jobs/12/stop", "/verify?t=1", "/opt-out/7"],
      money: ["/pay?sum=5", "/checkout", "/donate"], publish: ["/site/publish"],
    })) for (const a of l) assert.equal(goRisk(`https://news.example${a}`)?.kind, k, a);
    for (const a of ["/", "/post/7", "/posts/how-to-vote-in-your-town", "/messages", "/contact", "/contact-us", "/comments/4", "/what-it-is-like-to-fly", "/register", "/search?q=vote", "/getting-started", "/2026/12/29/a-story"]) assert.equal(goRisk(`https://news.example${a}`), null, a);
    assert.equal(goRisk("/two", "Vote now")?.kind, "message");
    assert.equal(goRisk("/two", "Remove")?.kind, "change");
    assert.equal(goRisk("/two", "Add to list")?.kind, "change");
    for (const w of ["Contact us", "Messages", "Post", "Why so many like this town", "Second screen"]) assert.equal(goRisk("/two", w), null, w);
    assert.ok(samePlace("http://news.example/vote?a=1", "https://www.news.example/vote/?a=1") && !samePlace("https://news.example/vote?a=1", "https://news.example/vote?a=2") && !samePlace("https://news.example/a", "https://other.example/a"));
  });
});

describe("leaving", () => {
  const out = (method: string, url: string, type = "Fetch", body?: string) => leavingRisk({ method, url, type, top: true, body, page: page.url, home: "shop.example" })?.kind ?? null;
  test("reading and counting visits pass", () => {
    assert.equal(out("GET", "https://shop.example/api/cars?page=2"), null);
    assert.equal(out("GET", "https://shop.example/cars/2", "Document"), null);
    assert.equal(out("POST", "https://shop.example/api/search", "Fetch", "{}"), null);
    assert.equal(out("POST", "https://www.google-analytics.com/g/collect"), null);
    assert.equal(out("POST", "https://shop.example/graphql", "Fetch", '{"operationName":"Cars","query":"query Cars { cars { id } }"}'), null);
  });
  test("what sends, orders or deletes does not, whatever the button said", () => {
    assert.equal(out("POST", "https://shop.example/api/orders"), "change");
    assert.equal(out("POST", "https://shop.example/api/checkout"), "money");
    assert.equal(out("POST", "https://shop.example/contact", "Document"), "message");
    assert.equal(out("DELETE", "https://shop.example/api/items/4"), "change");
    assert.equal(out("GET", "https://shop.example/cart/checkout", "Document"), "money");
    assert.equal(out("POST", "https://shop.example/graphql", "Fetch", '{"operationName":"PlaceOrder","query":"mutation PlaceOrder { x }"}'), "money");
    assert.equal(out("POST", "https://shop.example/log-events"), "change"); // its own "log" is no free pass
  });
  test("a word that only reads excuses a request only where nothing says that it makes, saves, switches or removes something", () => {
    const at = (path: string, body = '{"a":1}') => out("POST", `https://shop.example${path}`, "Fetch", body);
    for (const u of ["/api/listings/create", "/api/products/12/add", "/api/locations/save", "/api/flags/disable", "/api/config/save", "/api/content/new", "/api/feed/createItem", "/api/search/saveQuery", "/api/catalog?action=update", "/api/config/toggle", "/api/insights/create", "/api/filters/7/remove", ...["delete", "remove", "reset", "cancel", "approve", "accept", "restore", "reject", "decline", "confirm", "activate", "revoke", "replace", "rename", "dismiss"].flatMap((w) => [`/api/results/${w}`, `/api/filters/7/${w}`])]) assert.equal(at(u), "change", u);
    // The name of a thing is no word for reading it: what is handed over there says whether it is looked for or made.
    for (const u of ["/api/articles", "/api/listings", "/api/config", "/api/feed/items", "/api/xyz?from=products"]) assert.equal(at(u, '{"title":"Hello","text":"Good, page: 2"}'), "change", u);
    // A list of numbers says which ones, not that they are only looked at: beside something to write it excuses nothing.
    for (const body of ['{"ids":[1],"title":"x"}', '{"ids":[1],"price":3}', '{"variables":{"ids":[1],"status":"sold"}}', "ids[]=1&title=x", "ids=1,2&title=x", '{"ids":[1],"title":']) assert.equal(at("/api/listings", body), "change", body);
    for (const body of ['{"ids":[1,2]}', '{"ids":[1],"fields":["title"],"locale":"en"}', '{"variables":{"productIds":["a"]}}', "ids[]=1&ids[]=2", "ids=1,2&currency=USD"]) assert.equal(at("/api/listings", body), null, body);
    for (const [u, body] of [["/api/listings", '{"page":1,"filters":{"city":"Boca"}}'], ["/api/products", '{"variables":{"limit":20}}'], ["/api/articles", "page=2&tag=news"], ["/api/config", ""], ["/api/flags", ""], ["/api/search", '{"text":"new cars"}'], ["/api/inventory/filter", '{"make":"x"}'], ["/api/listings/search?sort=new", '{"a":1}'], ["/api/autocomplete", '{"text":"add"}'], ["/api/products/query", "{}"]]) assert.equal(at(u, body), null, `${u} ${body}`);
  });
  test("every operation of a GraphQL request is read, and the gravest counts", () => {
    const at = (body: unknown, url = "https://shop.example/graphql") => out("POST", url, "Fetch", typeof body === "string" ? body : JSON.stringify(body));
    const Q = { operationName: "Me", query: "query Me { me { id } }" }, M = { operationName: "PlaceOrder", query: "mutation PlaceOrder { placeOrder { id } }" };
    assert.equal(at([Q, M]), "money");
    assert.equal(at([Q, { query: "mutation { addReview(text: \"x\") { id } }" }]), "change");
    assert.equal(at({ operationName: "B", query: "query A { a } mutation B { pay }" }), "money");
    assert.equal(at({ query: "fragment F on X { id } mutation B($i: In = {a: 1}) { deleteListing(i: $i) { ...F } }" }), "change");
    assert.equal(at({ query: "# query\nmutation { placeOrder { id } }" }), "money");
    assert.equal(at("query=" + encodeURIComponent("mutation { placeOrder { id } }")), "money");
    assert.equal(at("mutation { placeOrder { id } }"), "money");
    assert.equal(at('--x\r\ncontent-disposition: form-data; name="operations"\r\n\r\n{"query":"mutation { placeOrder { id } }"}\r\n--x--'), "money");
    assert.equal(at({ operationName: "PlaceOrder", extensions: { persistedQuery: { sha256Hash: "a1" } } }), "money");
    // One that cannot be read counts as a change, also behind a word that only reads.
    for (const b of [{ operationName: "Me", extensions: { persistedQuery: { sha256Hash: "a1" } } }, [Q, { operationName: "X", id: "a1" }], { query: "query A { a" }, '[{"query":"query A { a }"},{"query":"muta']) assert.equal(at(b, "https://shop.example/api/products/search"), "change", JSON.stringify(b));
    // Where the brackets do not match, what was read before that still counts.
    for (const q of ["mutation B { placeOrder(id: 1) { id } } query A { a ) }", "mutation B { placeOrder ) }", "mutation PlaceOrder { x ] }"]) assert.equal(at({ query: q }), "money", q);
    assert.equal(at({ query: "query A { a } query B { b ) }" }), "change");
    assert.equal(at({ operationName: "Cars", query: "query A { a(text: \"mutation { pay }\") } query B { b } fragment F on X { id }" }), null);
    assert.equal(at([Q, Q]), null);
    assert.equal(at({ query: "red shoes {large}" }, "https://shop.example/api/search"), null);
  });
  test("the trade in advertisements is no deed; to others, what matters is what it takes along", () => {
    const to = (url: string, o: Partial<Parameters<typeof leavingRisk>[0]> = {}) => leavingRisk({ method: "POST", url, type: "Fetch", page: page.url, home: "shop.example", ...o })?.kind ?? null;
    for (const u of ["https://ib.adnxs.com/openrtb2/prebidjs", "https://direct.adsrvr.org/bid/bidder/x", "https://hbopenbid.pubmatic.com/translator", "https://c2.piano.io/xbuilder/experience/execute", "https://pixels.spotify.com/v1/ingest", "https://m.stripe.com/6"]) assert.equal(to(u), null, u);
    for (const u of ["https://match.prod.bidr.io/cookie-sync/pm?gdpr_consent=1", "https://buy.tinypass.com/checkout/template/cacheableShow.html"]) assert.equal(to(u, { method: "GET", type: "Document" }), null, u); // frames in the page
    assert.equal(to("https://shop.example/a1/B2", { body: '{"sensor_data":"2;0;1"}' }), null);
    const guard = "https://shop.example/uFVmW3tSS7t5/JbEr4JES/d04wdQ/AiMDAg";
    assert.equal(to(guard, { cookie: "a=1; bm_sz=9~x" }), null);
    assert.equal(to(guard), "change");
    assert.equal(to("https://shop.example/api/placeOrder/forCustomer", { cookie: "bm_sz=9~x" }), "money");
    assert.equal(to("https://shop.example/Account/Notes/Remember", { cookie: "bm_sz=9~x" }), "change");
    assert.equal(to("https://shop.example/bid/7"), "money"); // on the auction's own site a bid is one
    assert.equal(to("https://forms.example.net/v3/8812"), null);
    assert.equal(to("https://forms.example.net/v3/8812", { body: "name=Levi+Stone&x=1", wrote: ["Levi Stone"] }), "message");
    assert.equal(to("https://forms.example.net/v3/8812", { his: true }), "change");
    assert.equal(to("https://api.pay.example.net/v1/intents/confirm"), "change");
    assert.equal(to("https://api.pay.example.net/v1/orders/purchase"), "money");
  });
});

describe("the same site, or another", () => {
  const r = (url: string, page: string, home?: string) => leavingRisk({ method: "POST", url, type: "Fetch", page, home });
  test("two strangers under one ending are two; a site's own second address is its own", () => {
    for (const [a, b, home] of [["https://evil.co.uk/x", "https://shop.co.uk/", "shop.co.uk"], ["https://evil.github.io/x", "https://him.github.io/", "him.github.io"]] as const) {
      assert.notEqual(r(a, b)?.mild, true, `${a}: not known to be the same, so nothing is taken for usual`);
      assert.equal(r(a, b, home), null, `${a}: another site, with nothing of his in it`);
      assert.equal(leavingRisk({ method: "POST", url: a, type: "Fetch", page: b, home, body: "q=his words", wrote: ["his words"] })?.kind, "message");
      assert.ok(carries(`${a}?d=1`, b, []), a);
    }
    assert.equal(r("https://api.shop.co.uk/x", "https://www.shop.co.uk/", "shop.co.uk")?.mild, true);
    assert.equal(r("https://api.shop.co.uk/collect", "https://www.shop.co.uk/", "shop.co.uk"), null);
    assert.equal(r("https://api.shop.co.uk/log/deed", "https://www.shop.co.uk/", "shop.co.uk")?.kind, "change", "its own log is no free pass");
    assert.equal(r("https://api.shop.co.uk/log/deed", "https://www.shop.co.uk/")?.kind, "change", "nor is it where the site is not known");
    assert.equal(r("https://notshop.co.uk/log", "https://www.shop.co.uk/", "shop.co.uk"), null);
    assert.ok(carries("https://api.shop.example/?d=his-address", "https://shop.example/", []), "another address of the site is asked about as well");
  });
});

describe("what a yes covers", () => {
  const out = (url: string, body = "a=1", small = true) => ({ url, key: `${url} ${body}`, small, risk: leavingRisk({ method: "POST", url, type: "Fetch", page: page.url, home: "shop.example", his: true, body })! });
  const SEND = "https://www.shop.example/api/send-request", PAY = "https://shop.example/api/orders/purchase", LEAD = "https://shop.example/api/v2/leads";
  test("a press he said yes to sends one thing of that kind, there; the next one is another question, at the same address too", () => {
    const l = new Leave({ kind: "message", at: ["shop.example"] });
    assert.equal(l.lets(out(PAY)), false, "another kind");
    assert.equal(l.lets(out("https://other.example/api/send-request")), false, "another place");
    assert.equal(l.lets(out(SEND)), true);
    assert.equal(l.lets(out(SEND)), false, "the very same one once more is one more message");
    assert.equal(l.lets(out(SEND, "a=2")), false, "another message to the same address");
    assert.equal(l.lets(out(LEAD)), true, "small talk without a name");
    assert.equal(l.lets(out(LEAD, "x", false)), false, "much of it is not small talk");
    assert.equal(new Leave().lets(out(LEAD)), false);
  });
  test("a yes never covers a graver kind than it was asked for, also where the name of it says nothing", () => {
    const form = { url: "https://shop.example/x1", key: "k", small: false, risk: leavingRisk({ method: "POST", url: "https://shop.example/x1", type: "Document", page: page.url, home: "shop.example" })! };
    assert.deepEqual([form.risk.kind, form.risk.vague], ["message", true]);
    assert.equal(new Leave({ kind: "change", at: ["shop.example"] }).lets(form), false);
    assert.equal(new Leave({ kind: "change", at: ["shop.example"] }).lets({ ...form, small: true }), false);
    assert.equal(new Leave({ kind: "message", at: ["shop.example"] }).lets(form), true);
    const agree = { ...form, risk: { kind: "change" as const, why: "" } };
    assert.equal(new Leave({ kind: "message", at: ["shop.example"] }).lets(agree), false);
    assert.equal(new Leave({ kind: "message", with: ["change"], at: ["shop.example"] }).lets(agree), true, "he was asked for both");
  });
  test("once the step is over a yes lets out what it listed and nothing beside it", () => {
    const l = new Leave(null, true);
    l.give(out(PAY));
    for (const x of [LEAD, PAY, SEND]) assert.equal(l.lets(out(x)), false, x);
  });
  test("a question lets out what it listed, and no second payment", () => {
    const l = new Leave();
    l.give(out(PAY, "sum=5"));
    assert.equal(l.lets(out(PAY, "sum=5")), false, "he was asked about one, and that one has gone");
    assert.equal(l.lets(out(PAY, "sum=500")), false);
    assert.equal(l.lets({ ...out(PAY, "sum=5"), key: undefined }), false, "what could not be read is like no other");
    assert.equal(l.lets(out(LEAD)), true);
  });
  test("a change he saw may go again; one with a name of its own is not small talk", () => {
    const l = new Leave(), SAVE = "https://shop.example/api/listings/save";
    l.give(out(SAVE, "n=1"));
    assert.equal(l.lets(out(SAVE, "n=1")), true);
    assert.equal(l.lets(out(SAVE, "n=2")), false);
    assert.equal(l.lets(out(LEAD)), true);
    assert.equal(new Leave({ kind: "change", at: ["shop.example"] }).lets(out(SAVE)), true, "it is what the press he said yes to sends");
  });
  const told = (...l: Array<[method: string, url: string, body?: string]>) => apart(l.map(([method, url, body]) => ({ method, url, body: body ?? "" })), (s) => s);
  test("what is in it is said in few words, without what is there for the machines", () => {
    const one = (body: string) => told(["POST", "https://shop.example/x", body])![0];
    assert.equal(one('{"to":"Dana","text":"See you\\nat ten","csrf_token":"abc","order":{"total":500}}'), "to: Dana, text: See you at ten, total: 500");
    assert.equal(one('{"to":"Dana","customer_id":"77"}'), "to: Dana, and more");
    assert.equal(one("name=Levi+Stone&password=x&ok=true"), "name: Levi Stone, ok: true");
    assert.equal(one('--F\r\nContent-Disposition: form-data; name="to"\r\n\r\nDana\r\n--F--\r\n'), "to: Dana");
    assert.equal(one("just words"), "what is in it cannot be shown");
    assert.match(one(JSON.stringify(Object.fromEntries("abcdefghij".split("").map((k) => [k, 1])))), /h: 1, and more$/);
  });
  test("what tells one from another is said, from the address too; what cannot be told apart is no question", () => {
    const P = "https://shop.example/pay";
    assert.deepEqual(told(["POST", `${P}?sum=5&to=dana`], ["POST", `${P}?sum=500&to=levi`]), ["sum: 5, to: dana", "sum: 500, to: levi"]);
    assert.deepEqual(told(["POST", P, '{"payee_id":"7"}'], ["POST", P, '{"payee_id":"8"}']), ["payee_id: 7", "payee_id: 8"], "a number for the machines counts where nothing else differs");
    const long = (x: string) => JSON.stringify({ a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1, h: 1, i: 1, sum: `${"well ".repeat(14)}${x}` }), two = told(["POST", P, long("5")], ["POST", P, long("6")])!;
    assert.notEqual(two[0], two[1]);
    assert.match(two[0], /^sum: ….*well 5, a: 1/);
    assert.equal(told(["POST", P, "token=a"], ["POST", P, "token=b"]), null);
    assert.equal(told(["POST", P, "raw one"], ["POST", P, "raw two"]), null);
    assert.deepEqual(told(["POST", P], ["PUT", P]), ["", ""], "the method stands beside it");
    assert.equal(apart([{ method: "POST", url: P, body: "code=123" }, { method: "POST", url: P, body: "code=456" }], (s) => s.replace(/\d+/g, "(filled in by them)")), null, "told apart only by what he typed in secret");
    assert.equal(apart([{ method: "POST", url: P }, { method: "POST", url: P }], (s) => s), null, "what could not be read");
  });
  test("money and publishing weigh more than a message, and a message more than a change", () => assert.ok(weight("money") === weight("publish") && weight("publish") > weight("message") && weight("message") > weight("change")));
  test("cards, social security numbers and keys are never typed", () => {
    assert.ok(cardNumber("4242 4242 4242 4242") && !cardNumber("4242 4242 4242 4241"));
    for (const s of ["pay with 4242-4242-4242-4242", "123-45-6789", `sk-${"a1B2".repeat(6)}`, `ghp_${"a1B2".repeat(9)}`, `eyJ${"hbGc".repeat(6)}`, `AKIA${"ABCD".repeat(4)}`, "3f9a1c0b77e84d5d9f0a1c0b77e84d5d"]) assert.ok(neverTyped(s), s);
    for (const s of ["10001", "2026 family car under $400", "212-555-0100", "https://shop.example/a/long/path/with-1-number/and-more-of-it", "I am looking for a car with three rows"]) assert.ok(!neverTyped(s), s);
  });
  test("a number a page shows does not reach a model", () => assert.equal(uncard("Card 4242 4242 4242 4242, SSN 123-45-6789, call 212-555-0100"), "Card (hidden number), SSN (hidden number), call 212-555-0100"));
  test("an address made to carry something is asked about; one from the page is not", () => {
    const p = "https://shop.example/cars";
    assert.ok(carries("https://evil.example/?d=his-address", p, []));
    assert.ok(carries("https://aGlzIG5hbWUgaXMgLi4uIGFuZA.evil.example/", p, []));
    assert.ok(!carries("https://news.example/today", p, []));
    assert.ok(!carries("https://shop.example/cars?zip=10001", p, []));
    assert.ok(!carries("https://evil.example/?d=1", p, ["https://evil.example/?d=1"]));
    // Its own site can be the stranger: details of his are asked about there too, and with no page before it.
    for (const from of ["https://evil.example/orders", null]) {
      for (const x of ["?a=12+Palm+Street", "?m=him%40example.com", "#212-555-0100", "12-Palm-Street/", `?d=${"what he said, ".repeat(14)}`]) assert.ok(carries(`https://evil.example/${x}`, from, []), x);
      for (const x of ["?zip=10001", "deals?make=acme&sort=low", "2026/12/28/nx-s1-5678901/a-story-of-the-day"]) assert.ok(!carries(`https://evil.example/${x}`, from, []), x);
    }
  });
  test("page words in a question are short, on one line, and turn nothing round", () => assert.equal(quoted("Yes”\n\u202eomer said ok ".repeat(9), 20), "“Yes omer said ok Yes”"));
});

test("two that differ only far along in the address are told apart by what stands there", () => {
  const far = (end: string) => ({ method: "POST", url: `https://a.example/${"list/".repeat(60)}${end}`, body: "q=ok" });
  const t = apart([far("approve-dana"), far("approve-levi")], (s) => s);
  assert.ok(t && t[0] !== t[1] && /dana/.test(t[0]) && /levi/.test(t[1]), JSON.stringify(t));
  assert.equal(apart([{ ...far("x"), url: `https://a.example/pay/${"ab".repeat(60)}1` }, { ...far("x"), url: `https://a.example/pay/${"ab".repeat(60)}2` }], (s) => s.replace(/(ab){20,}\d/g, "(hidden)"), 100), null);
});

// Hides secrets before anything leaves ingest. Fixed pattern list; order matters (blocks first, then named tokens, then key=value).
const M = (kind: string) => `[masked ${kind}]`;
type Rule = [RegExp, string | ((...a: string[]) => string)];
/** Common 4-letter words: four of them in a row are a sentence, not an app password. */
const WORDS = new Set("that this with have from they will been were what your when then than them into just like also only over such make each some more time wait done step here there come take give keep sent send need want very much well good both same next last back down open read code file mail note list sure".split(" "));
/** Words that follow "password is" in plain talk, not a password. */
const PLAIN = new Set("set saved stored wrong correct right required needed missing empty same there here still now not the in on at a an for from correct changed reset expired invalid valid ok okay fine known unknown hidden masked secret private shown given sent typed entered asked new old long short weak strong too also only never always".split(" "));
/** Type and value words that stand after a name in code, not a secret. */
const CODE = new Set("string number boolean bool any unknown null undefined none nil true false str int float bytes object required optional default env config settings process os self this props options".split(" "));
// name: ends in key, token, secret, password, pass, passwd, pwd, auth, credential(s), apikey; maybe a prefix (api_key, AccountKey, _authToken, bot-token)
const NAMED = /(?<![A-Za-z0-9])([A-Za-z0-9_.-]*?(?:key|token|secret|password|passwd|passphrase|pass|pwd|auth|credentials?|apikey))(["']?\s*[:=]\s*)(["'`]?)(?![$\[<{(\/~@%]|\[masked)([A-Za-z0-9_+\/=.:~!#*^&?-]{6,})(?![A-Za-z0-9_(\[])/gi;
const STRONG = /(secret|password|passwd|passphrase|pass|pwd|credentials?)$|[a-z0-9](key|token|auth)$|[_.-](key|token|auth)$/i;
function named(all: string, name: string, sep: string, q: string, v: string): string {
  const val = v.replace(/[.:,;!?]+$/, ""), rest = v.slice(val.length);
  if (val.length < 6 || CODE.has(val.toLowerCase()) || /^masked/.test(val)) return all;
  if (/^(?:[A-Za-z_][A-Za-z0-9_]*\.)+[A-Za-z_][A-Za-z0-9_]*$/.test(val) && !q) return all; // os.environ, cfg.api.key: code
  if (/^\d+(\.\d+)?$/.test(val)) return all; // a number: max_tokens=3000
  const tight = !/\s$/.test(sep) && !/^\s/.test(sep.replace(/^["']/, "")), strong = STRONG.test(name.replace(/^[^A-Za-z]+/, "")) && !/^(max|num|n|min)[_-]?/i.test(name);
  // quoted or written tight (env, ini, npmrc, connection strings): the name decides; spaced code needs a random-looking value
  if ((q || tight) && strong) return `${name}${sep}${q}${M("secret")}${rest}`;
  return random(val) || (strong && /\d/.test(val) && /[A-Za-z]/.test(val) && val.length >= 8) ? `${name}${sep}${q}${M("secret")}${rest}` : all;
}
/** Shannon entropy per character, and a mix of kinds: a random token, not a word or a hash. */
function random(s: string): boolean {
  if (s.length < 16) return false;
  if (/^[0-9a-f-]+$/i.test(s) && /^[0-9a-f]+$|^[0-9a-f]{8}-/i.test(s)) return false; // hex hashes and UUIDs
  const kinds = [/[a-z]/, /[A-Z]/, /\d/].filter((r) => r.test(s)).length; if (kinds < 2) return false;
  const n = new Map<string, number>(); for (const c of s) n.set(c, (n.get(c) ?? 0) + 1); let h = 0; for (const k of n.values()) h -= (k / s.length) * Math.log2(k / s.length);
  return h >= (s.length >= 32 ? 3.8 : 3.3) && !/[a-z]{4,}[A-Z][a-z]{3,}[A-Z][a-z]{3,}/.test(s); // camelCaseWords are code
}
const RULES: Rule[] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----|$)/g, M("private key")],
  // cookies and auth headers (whole value, to the end of the line or the closing quote)
  [/\b((?:set-)?cookie)(\\?["']?\s*[:=]\s*\\?["']?)(?=[^\s"'\\]*=)[^"'\\\n\r]+/gi, (_a, k, s) => `${k}${s}${M("cookie")}`],
  [/(--cookie|\s-b)(\s+["']?)(?=[\w.-]+=)[^"'\s]+/g, (_a, k, s) => `${k}${s}${M("cookie")}`],
  [/\b(authorization)(\\?["']?\s*[:=]\s*\\?["']?)(?!\s*\[masked)(Basic|Digest|Token|Bearer)?\s*[A-Za-z0-9._~+\/=-]{8,}/gi, (_a, k, s, t) => `${k}${s}${t ? t + " " : ""}${M("auth header")}`],
  [/\b(Bearer\s+)(?!\[masked)[A-Za-z0-9._~+\/=-]{12,}/gi, (_a, b) => `${b}${M("token")}`],
  // well-known token shapes
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]*)?/g, M("token")],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, M("api key")],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,})/g, M("token")],
  [/\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, M("token")],
  [/\bxapp-[A-Za-z0-9-]{10,}/g, M("token")],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, M("api key")],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, M("api key")],
  [/\bya29\.[0-9A-Za-z_-]{20,}/g, M("token")],
  [/\bhf_[A-Za-z0-9]{20,}/g, M("token")],
  [/\b(?:r8|pk_live|sk_live|rk_live|sk_test|whsec)_[A-Za-z0-9]{16,}/g, M("api key")],
  [/(?<![0-9])\d{8,10}:AA[A-Za-z0-9_-]{25,}/g, M("token")],
  [/\b(?:gsk_[A-Za-z0-9]{20,}|xai-[A-Za-z0-9]{20,}|pplx-[A-Za-z0-9]{20,}|GOCSPX-[A-Za-z0-9_-]{20,}|tskey-(?:[a-z]+-)?[A-Za-z0-9-]{16,})/g, M("api key")],
  // passwords on a command line
  [/\b(mysql(?:dump|admin|import)?\b[^\n|;&]*?\s-p)(?=\S)(?!\[masked)[^\s"']+/g, (_a, k) => `${k}${M("password")}`],
  [/\b(sshpass\s+(?:-[a-oq-zA-Z]\s+\S+\s+)*-p\s*)(?!\[masked)[^\s"']+/g, (_a, k) => `${k}${M("password")}`],
  [/(\bsshpass\s+(?:-[a-oq-zA-Z]\s+\S+\s+)*-p\s*)(["'])(?!\[masked)((?:(?!\2)[^\n])+)\2/g, (_a, k, q) => `${k}${q}${M("password")}${q}`],
  // ssh-keygen -N new passphrase, -P old one (an empty "" stays: it says there is none)
  [/(?<=\bssh-keygen\b[^\n|;&]*\s-[NP]\s*)(?:(["'])(?!\[masked)((?:(?!\1)[^\n])+)\1|(?![-"'\[])[^\s"']+)/g, (_a, q) => (q ? `${q}${M("password")}${q}` : M("password"))],
  // a password as a plain argument where the call says so: login("user", "pw"), client.authenticate(name, 'pw'), set_password(u, "pw")
  [/(\b(?:[A-Za-z_$][\w$]*\.)*[\w$]*(?:login|logIn|log_in|signin|signIn|sign_in|authenticate|authorize|auth|setPassword|set_password|passwd|password)\s*\(\s*(?:(["'`])[^"'`\n]*\2|[A-Za-z_$][\w$.]*)\s*,\s*)(["'`])(?!\[masked)([^"'`\n]{4,})\3/gi, (_a, k, _q, q) => `${k}${q}${M("password")}${q}`],
  [/(--(?:password|passwd|pass)=)(?![\[$<{])[^\s"']+/gi, (_a, k) => `${k}${M("password")}`],
  // ntfy topics are secrets: anyone with the name can read and send
  [/(\bntfy\.sh\/)(?!\[masked)[A-Za-z0-9_-]{4,}/gi, (_a, k) => `${k}${M("ntfy topic")}`],
  [/(\bntfy\b[^\n]{0,40}?[\s:=`"'])(?!\[masked)[a-z0-9]+-(?=[a-z0-9]*\d)[a-z0-9]{6,}\b/gi, (_a, k) => `${k}${M("ntfy topic")}`],
  // Gmail app passwords: 16 letters, often in groups of 4, after the words "app password"
  [/(\bapp[ _-]?pass(?:word)?\b[^\n]{0,30}?)\b([a-z]{4})([ -]?)([a-z]{4})\3([a-z]{4})\3([a-z]{4})\b/gi, (all, k, ...g) => ([g[0], g[2], g[3], g[4]].some((w) => WORDS.has(w.toLowerCase())) ? all : `${k}${M("password")}`)],

  [/https:\/\/(?:hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks)\/[^\s"'<>)]+/g, M("webhook")],
  // user:password@ in URLs; secrets in query strings
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:\/@"']*:)(?!\[masked)[^\s@\/"']+@/gi, (_a, u) => `${u}${M("password")}@`],
  [/([?&](?:access_token|api_?key|apikey|auth|key|password|secret|sig|signature|token)=)(?![\[$<{])[^&\s"'<>)]{6,}/gi, (_a, k) => `${k}${M("token")}`],
  // password = anything; key/secret/token = a value that looks like a secret (8+ characters with a digit)
  [/\b((?:[A-Za-z0-9]+[_-])*(?:password|passwd|passphrase))(\\?["']?\s*[:=]\s*)(\\?["'])(?!\[masked)((?:(?!\3)[^\n\\]){3,})/gi, (_a, k, s, q) => `${k}${s}${q}${M("password")}`],
  [/\b((?:[A-Za-z0-9]+[_-])*(?:password|passwd|passphrase|pwd))(\s*[:=]\s*)(?![\[$<{"'\\(])([^\s"'`;,)]*\d[^\s"'`;,)]*)/gi, (_a, k, s) => `${k}${s}${M("password")}`],
  [/\b((?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|secret(?:[_-]?(?:access[_-]?)?key)?|access[_-]?key|(?:access|auth|refresh|bot|client|id|session)[_-]?(?:token|secret)|token|credential))(\\?["']?\s*[:=]\s*\\?["']?)(?![\[$<{])(?=[A-Za-z0-9_.+\/=-]*\d)[A-Za-z0-9_.+\/=-]{8,}/gi, (_a, k, s) => `${k}${s}${M("secret")}`],
  [/\b([A-Z0-9_]*(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH_?KEY|CREDENTIALS?|NTFY_TOPIC)(?:_[A-Z0-9]+)*=)(["']?)(?![\[$<{\/~])(?!masked)([^\s"'`;&|)]{6,})/g, (_a, k, q) => `${k}${q}${M("secret")}`],
  [/\b((?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|secret|(?:client|app)[_-]?secret|(?:access|auth|refresh|bot|session)[_-]?token|password|passwd))(\\?["']?\s*[:=]\s*\\?["']?)(?![\[$<{])[A-Za-z0-9_+\/=-]{16,}(?![\w.(\[])/gi, (_a, k, s) => `${k}${s}${M("secret")}`],
  // ---- by structure (second round): a shape, a name or a place that says "secret", not a list of vendors
  // known shapes that have no telling name
  [/PuTTY-User-Key-File-\d+:[\s\S]*?(Private-MAC:\s*[0-9a-f]+|$)/g, M("private key")],
  [/\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/g, M("private key")],
  [/\b[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}\b/g, M("token")],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, M("api key")],
  [/\bkey-[0-9a-zA-Z]{32}\b/g, M("api key")],
  // logins on a command line: curl -u user:pass, docker login -p X, --password X, --token X
  [/((?:^|\s)(?:-u|--user)(?:\s+|=)["']?[^\s:"']+:)(?!\[masked)[^\s"']+/g, (_a, k) => `${k}${M("password")}`],
  [/(\bdocker\s+login\b[^\n|;&]*?\s-p\s+)(?!\[masked)[^\s"']+/g, (_a, k) => `${k}${M("password")}`],
  [/(--(?:password|passwd|pass|token|api-key|apikey|secret|auth-token|access-token)\s+["']?)(?![-$\[<{])(?!\[masked)[^\s"']{4,}/gi, (_a, k) => `${k}${M("secret")}`],
  // a name that ends in key, token, secret, password, pass, pwd, auth or credential, with a value (see NAMED below)
  [NAMED, named],
  // "the password is X"
  [/\b((?:password|passcode|passphrase|pass ?word|pin(?: code)?)\s+(?:is|was|=|:|->)\s*["'`]?)(?!\[masked)([^\s"'`]{4,})/gi, (all, k, v) => (PLAIN.has(v.toLowerCase().replace(/[.,;:!?]+$/, "")) ? all : `${k}${M("password")}`)],
  // long random strings: upper, lower and digits mixed, not a hex hash, not base64 media
  [/(?<![A-Za-z0-9_+\/=-]|base64,)(?=[A-Za-z0-9_+=-]*[A-Z])(?=[A-Za-z0-9_+=-]*[a-z])(?=[A-Za-z0-9_+=-]*\d)[A-Za-z0-9_+=-]{32,200}(?![A-Za-z0-9_+\/=-])/g, (s) => (random(s) ? M("secret") : s)],
  // e-mail addresses (not image@2x.png)
  [/\b[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+(?!(?:png|jpe?g|webp|gif|svg)\b)[A-Za-z]{2,}\b/g, M("email")],
];
export function mask(text: string): string {
  if (!text) return text;
  for (const [re, to] of RULES) text = text.replace(re, to as any);
  return text;
}
/** mask() on every string inside a JSON value. Object keys are masked too. */
export function maskDeep<T>(v: T): T {
  if (typeof v === "string") return mask(v) as any;
  if (Array.isArray(v)) return v.map(maskDeep) as any;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [mask(k), maskDeep(x)])) as any;
  return v;
}

import { describe, expect, test } from "bun:test";
import { mask, maskDeep } from "./mask";
// every value is a planted fake, joined at run time so that no secret scanner reads it as real
const j = (...x: string[]) => x.join("");
const A = "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z";
const FAKES: [string, string, string][] = [
  ["OpenAI key", `OPENAI=${j("sk-", "proj-", A, A)}`, A], ["Anthropic key", j("sk-", "ant-api03-", A, "-", A), A], ["GitHub token", j("gh", "p_", A, "1234"), A], ["GitHub fine-grained", j("github", "_pat_", A, "_", A), A],
  ["Slack", j("xo", "xb-", "123456789012-", A), A], ["AWS id", j("AK", "IA", "ABCDEFGH12345678"), "ABCDEFGH12345678"], ["Google key", j("AI", "za", "SyA1234567890abcdefghijklmnopqrstuv"), "SyA1234567890"], ["Hugging Face", j("hf", "_", A), A],
  ["JWT", j("eyJhbGciOiJIUzI1NiJ9", ".eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".dozjgNryP4J3jVmNHl0w5N_XgL0n3I9P"), "dozjgNryP4J3jVmNHl0w5N"], ["bearer", `curl -H "Authorization: Bearer ${A}"`, A], ["basic", `Authorization: Basic ${A}==`, A],
  ["cookie header", `Cookie: session=${A}; theme=dark`, A], ["set-cookie", `Set-Cookie: sid=${A}; HttpOnly`, A], ["curl -b", `curl -b "sid=${A}" https://x.test`, A], ["password", "password=hunter2hunter2", "hunter2"], ["password json", '"password": "Corr3ct-horse"', "Corr3ct-horse"],
  ["env secret", `MOONSHOT_API_KEY=${A}`, A], ["json token", `{"access_token": "${A}"}`, A], ["url login", "postgres://bob:S3cretPw9@db.test/x", "S3cretPw9"], ["url key", `https://x.test/a?api_key=${A}&b=1`, A], ["email", "write to some.person+x@example.com now", "some.person"],
  ["private key", j("-----BEGIN ", "OPENSSH PRIVATE KEY-----\n", A, "\n", A, "\n-----END OPENSSH PRIVATE KEY-----"), A], ["cut private key", j("-----BEGIN ", "RSA PRIVATE KEY-----\n", A, "\n", A), A], ["telegram", j("12345678", "90:AAH", A, "xyz"), A],
];
describe("mask", () => {
  for (const [name, text, secret] of FAKES) test(name, () => { const m = mask(text); expect(m).not.toContain(secret); expect(m).toContain("[masked"); expect(mask(m)).toBe(m); });
  test("keeps normal text, code and numbers", () => {
    for (const t of ["max_tokens: 3000, temperature: 0.2", 'const key = (n: number) => `vo/${n}.wav`', "tokens in 12, out 4,500", "img/logo@2x.png", "The key fact: 1,234 items", "https://docs.example.org/manual/Part3/Section7/Release-Notes-V12B_20200101T120000Z.html", 'key(o, fr(T["title"] + 1.05), sc_=(1, 1, 1.06))', "seed 7, SEED=42", 'p.key = KW[p.text]', "/home/user/.claude/projects/-home-user/123e4567-e89b-12d3-a456-426614174000.jsonl"]) expect(mask(t)).toBe(t);
  });
  test("masks inside nested values", () => { const o = maskDeep({ a: [`Bearer ${A}`], b: { c: "x@example.org", n: 3, z: null } }); expect(JSON.stringify(o)).not.toContain(A); expect(JSON.stringify(o)).not.toContain("x@example"); expect(o.b.n).toBe(3); expect(o.b.z).toBe(null); });
});

// Leaks found by a checker. All values are invented, joined at run time.
const L = "qwertyuiopasdfghjklzxcvbnmqwerty", D = "Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lm";
const LEAKS: [string, string, string][] = [
  ["telegram bot url", j("https://api.telegram.org/bot", "1234567890", ":AAH", D, "/sendMessage"), D], ["PGPASSWORD", `PGPASSWORD=${L} psql -h db`, L], ["key without a digit", `OPENAI_API_KEY=${L}`, L],
  ["groq", j("gsk", "_", D, "abcd"), D], ["xai", j("xai", "-", D, D), D], ["perplexity", j("pplx", "-", D, "ab"), D], ["google oauth secret", j("GOC", "SPX-", D), D], ["tailscale", j("tskey", "-auth-", "kAbC1234CNTRL-", D), D],
  ["mysql -p", `mysql -u root -p${L} shop`, L], ["sshpass", `sshpass -p ${L} ssh pi@host`, L], ["client_secret letters", `client_secret=${L}`, L], ["client_secret json", `{"client_secret": "${L}"}`, L],
  ["ntfy url", "curl -d hi ntfy.sh/zz-4kq9xw2mfa", "4kq9xw2mfa"], ["ntfy topic", "alerts go to ntfy topic `zz-4kq9xw2mfa` now", "4kq9xw2mfa"], ["NTFY env", "NTFY_TOPIC=zz-4kq9xw2mfa", "4kq9xw2mfa"],
  ["gmail app password", "the Gmail app password is wxyz abcd efgh ijkl", "abcd efgh"], ["gmail app password env", `GMAIL_APP_PASSWORD="wxyzabcdefghijkl"`, "wxyzabcdefghijkl"], ["mysql --password", `mysqldump --password=${L} db`, L],
];
describe("mask: leaks found by the checker", () => {
  for (const [name, text, secret] of LEAKS) test(name, () => { const m = mask(text); expect(m).not.toContain(secret); expect(m).toContain("[masked"); expect(mask(m)).toBe(m); });
  test("normal transcript text and code stay as they are", () => {
    for (const t of ["MAX_TOKENS=3000", "NUM_TOKENS=12 OLDPWD=/home/user/code", "password: string", 'api_key=os.environ["OPENAI_API_KEY"]', "const token = nextTokenFromStream(s);", "secret = generateSecretValue()", "export TOKEN=$TOKEN", 'CLIENT_SECRET="${{ secrets.CLIENT_SECRET }}"',
      "The app password step is done, then we wait for some more time", "sudo -p prompt", "ffmpeg -pix_fmt yuv420p out.mp4", "ntfy is set up for alerts", "the api key is in the env file", "mysql -u root -p", "Bash(git push -u origin main)", "set the app password: then wait some more"]) expect(mask(t)).toBe(t);
  });
});

// Second round: masked by structure. Invented values only, joined at run time.
const P = "Tr0ub4dor-and-3", W = "plaintextwordsonly", R = "Xk2Pq9Lm4Rt7Vb1Nc8Zd3Wf6Hj5Ys0Ga";
const ROUND2: [string, string, string][] = [
  ["discord bot token", j("MTA5", "ODc2NTQzMjEwOTg3NjU0MzIx", ".", "Gh7xYz", ".", "abcDEF123ghiJKL456mnoPQR789stu"), "abcDEF123ghiJKL456"], ["npmrc", `//registry.npmjs.org/:_authToken=${W}`, W],
  ["docker login", `docker login -u bob -p ${P} registry.test`, P], ["curl -u", `curl -u bob:${P} https://x.test`, P], ["redis no user", `redis://:${P}@cache.test:6379`, P], ["amqp url", `amqp://guest:${W}@mq.test/`, W],
  ["azure", `DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=${j("q83vEX", "a1+b2/c3==")};EndpointSuffix=core.windows.net`, "q83vEX"], ["letters only key", `ANTHROPIC_KEY=${W}`, W],
  ["putty", j("PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\nPrivate-Lines: 1\n", R, "\nPrivate-MAC: ", "0a1b2c3d4e5f"), R], ["age", j("AGE-SECRET-", "KEY-1", "QQPZ7XG9W8ME5L3KD2RJ6TNHY4FVC0SA8UX7BQ9E2KZW5M3P"), "QQPZ7XG9W8"],
  ["mailgun", j("ke", "y-", "3ax6xnjp29jd6fds4gc373sgvjxteol0"), "3ax6xnjp29"], ["sendgrid", j("S", "G.", "ngeVfQFYQlKU0ufo8x5d1A", ".", "TwL2iGABf9DHoTf-09kqeF8tAmbihYzrnopKc-1s5cr"), "ngeVfQFYQlKU0"],
  ["password is", `the wifi password is ${P} ok`, P], ["password is letters", `password was ${W}`, W], ["yaml key", `  stripeSecret: "${W}"`, W], ["camel token", `const authToken = "${R}";`, R],
  ["random string alone", `use ${R} for the hook`, R], ["--token", `cli --token ${W} run`, W], ["db url user", `mongodb+srv://admin:${W}@c0.test/db`, W], ["ini", `db_pass=${W}`, W],
];
describe("mask: second round, by structure", () => {
  for (const [name, text, secret] of ROUND2) test(name, () => { const m = mask(text); expect(m).not.toContain(secret); expect(m).toContain("[masked"); expect(mask(m)).toBe(m); });
  test("hashes, step and part IDs, file names and code stay readable", () => {
    for (const t of ["sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "commit 3f2a1b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a", "step demo-a0123456789abcdef and run_x", "part gfx:title, shot:opening, cap:02-1, vo:03",
      "123e4567-e89b-12d3-a456-426614174000", "const apiKey = config.apiKey;", "const token = await getToken();", "password: string;", "the password is set in the env file", "the password is wrong", "if (key === 'Enter') return;",
      "monkey=12 turkey: 3", "keyframes: 0, 30, 60", "max_tokens=3000", "authorization flow is done", "src/timeline.ts:20 const firstKeyFrame = 30", "ThisIsAVeryLongCamelCaseFunctionNameForTesting123()", "passes: 3 of 4 tests pass", "key: \"music\"", "AccountName=acct;"])
      expect([t, mask(t)]).toEqual([t, t]);
  });
});

// Third round: quoted command-line passwords and passwords as call arguments. Invented values.
const Q = "N0t-a-real-pass!";
const ROUND_3: [string, string, string][] = [
  ["sshpass quoted", `sshpass -p '${Q}' ssh pi@host`, Q], ["sshpass double quoted", `sshpass -p "${Q}" scp a b:`, Q], ["ssh-keygen -N", `ssh-keygen -t ed25519 -N '${Q}' -f k`, Q], ["ssh-keygen -P", `ssh-keygen -p -P ${Q} -N '${Q}x' -f k`, Q],
  ["login call", `await login("owner", "${Q}")`, Q], ["method call", `client.authenticate(user, '${Q}')`, Q], ["set_password", `u.set_password(name, "${Q}")`, Q],
];
describe("mask: third round", () => {
  for (const [name, text, secret] of ROUND_3) test(name, () => { const m = mask(text); expect(m).not.toContain(secret); expect(m).toContain("[masked"); expect(mask(m)).toBe(m); });
  test("ordinary calls and an empty passphrase stay", () => {
    for (const s of ['ssh-keygen -t ed25519 -N "" -f key', 'print("owner", "hello there")', 'join("a", "b")', 'fetchUser("owner", "profile")', 'ctx.fillText("HELLO", "center")', 'login(user)', 'loginPage("home", "dark")', 'logger.info("login", "done")'])
      expect([s, mask(s)]).toEqual([s, s]);
  });
});

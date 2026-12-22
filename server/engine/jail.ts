// Run a command that can write only inside the given folders, and that has no TCP network ("nonet") or has it ("net"). Linux Landlock, no root needed.
// usage: bun jail.ts <net|nonet> <writable>[:<writable>...] -- <cmd> <args...>     The kernel enforces it, also for every child process.
import { dlopen, FFIType as F, ptr } from "bun:ffi";
const i = process.argv.indexOf("--"), net = process.argv[2] === "net", dirs = process.argv[3].split(":").filter(Boolean), cmd = process.argv.slice(i + 1);
const c = dlopen("libc.so.6", {
  syscall: { args: [F.i64, F.ptr, F.i64, F.i64, F.i64, F.i64], returns: F.i64 },
  open: { args: [F.ptr, F.i32], returns: F.i32 }, prctl: { args: [F.i32, F.u64, F.u64, F.u64, F.u64], returns: F.i32 },
  execvp: { args: [F.ptr, F.ptr], returns: F.i32 },
}).symbols;
const z = (s: string) => Buffer.from(s + "\0");
const die = (m: string): never => { console.error("jail: " + m); process.exit(126); };
const bit = (...n: number[]) => n.reduce((a, b) => a | (1n << BigInt(b)), 0n);
const WRITE = bit(1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14), FILE = bit(1, 14), NET = bit(0, 1);
const abi = Number((c.syscall as any)(444, null, 0, 1, 0, 0));
if (abi < 4) die(`this kernel cannot fence the build (${abi < 0 ? "Landlock is off or missing" : `Landlock version ${abi}`}; Linux 6.7 or later with Landlock is needed). The build did not run. To build without the fence, with all your rights, put STUDIO_NO_SANDBOX=1 in the .env file of the Studio and restart it.`);
const attr = new BigUint64Array([WRITE, net ? 0n : NET]), rs = Number((c.syscall as any)(444, ptr(attr), 16, 0, 0, 0));
if (rs < 0) die("no ruleset");
for (const d of [...dirs, "/dev"]) {
  const p = z(d), fd = c.open(ptr(p), 0o10000000 /* O_PATH */); if (fd < 0) die(`no folder ${d}`);
  const r = Buffer.alloc(12); r.writeBigUInt64LE((await Bun.file(d).stat()).isDirectory() ? WRITE : FILE, 0); r.writeInt32LE(fd, 8);
  if (Number((c.syscall as any)(445, rs as any, 1, ptr(r) as any, 0, 0)) !== 0) die(`rule failed for ${d}`);
}
if (c.prctl(38, 1n, 0n, 0n, 0n) !== 0) die("no_new_privs failed");
if (Number((c.syscall as any)(446, rs as any, 0, 0, 0, 0)) !== 0) die("restrict failed");
const av = cmd.map(z), arr = new BigUint64Array([...av.map((b) => BigInt(ptr(b))), 0n]);
c.execvp(ptr(av[0]), ptr(arr)); die(`cannot start ${cmd[0]}`);

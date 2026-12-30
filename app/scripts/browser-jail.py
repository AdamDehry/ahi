#!/usr/bin/python3 -IB
"""The room the panel's real browser runs in (src/browser/host.ts starts it; BROWSER.md says why it is built so).

  browser-jail.py enter <config.json>     outside: becomes a user of its own, with no right over anything out here, and runs `room`
  browser-jail.py room <config.json>      opens a process, network and ipc room, and runs `inside` as its first process
                                          (in the room: takes the disk away, leaves one door, and becomes the browser)

Config: {run, engine, libs, fonts, profile, downloads, args[]}. `run` holds three sockets of the host's: net.sock and
live.sock (its guarded proxy, for pages and for their live lines) and cdp.sock (its line to the browser).

No root is needed. Ubuntu 24.04 lets only programs it knows by name be more than nobody in a room of their own; `rootlesskit`
is a name it has for this very work, and `enter` takes that name itself. It gives no right over anything outside, it works
where a service may gain no rights (NoNewPrivileges, which stays on), and a system without such names needs none.
"""
import asyncio
import ctypes
import fcntl
import json
import os
import resource
import signal
import socket
import struct
import sys

WEB, LIVE = 3128, 3129  # inside the room only; nothing outside can see them
libc = ctypes.CDLL(None, use_errno=True)
RDONLY, NOSUID, NODEV, NOEXEC, REMOUNT, BIND, REC, PRIVATE = 1, 2, 4, 8, 32, 4096, 16384, 1 << 18


def call(name, *args):
    if getattr(libc, name)(*args) == -1:
        n = ctypes.get_errno()
        raise OSError(n, f"{name}: {os.strerror(n)}")


def shut(first):
    """Whatever was open before, from this number to the last there can be, is not open any more. It works or the room does not open."""
    if libc.syscall(436, ctypes.c_uint(first), ctypes.c_uint(0xFFFFFFFF), ctypes.c_uint(0)) == -1:  # close_range
        raise OSError(ctypes.get_errno(), "close_range")


def mount(src, to, kind=None, flags=0, data=None):
    call("mount", *(x.encode() if x else None for x in (src, to, kind)), ctypes.c_ulong(flags), data.encode() if data else None)


def bind(src, to, flags):
    """`src` seen at `to`, with nothing it could be used for beyond `flags`."""
    if os.path.isdir(src):
        os.makedirs(to, exist_ok=True)
    else:
        os.makedirs(os.path.dirname(to), exist_ok=True)
        open(to, "a").close()
    mount(src, to, None, BIND)
    mount(None, to, None, REMOUNT | BIND | NOSUID | flags)


def enter(config):
    shut(3)
    run, uid, gid = json.load(open(config))["run"], os.getuid(), os.getgid()
    try:
        with open("/proc/self/attr/apparmor/current", "w") as f:
            f.write("changeprofile rootlesskit")
    except OSError:
        pass  # no such policy here; where there is one after all, the next lines fail, and there is no room
    call("unshare", 0x10000000 | 0x00020000)  # NEWUSER, NEWNS
    for f, v in (("setgroups", "deny"), ("uid_map", f"0 {uid} 1"), ("gid_map", f"0 {gid} 1")):  # this user onto itself, and nobody else
        with open(f"/proc/self/{f}", "w") as h:
            h.write(v)
    mount(None, "/", None, 0x44000)  # MS_REC | MS_PRIVATE: nothing mounted in here is seen out there
    env = {"PATH": "/usr/bin:/bin", "HOME": run, "XDG_RUNTIME_DIR": run, "LANG": "C.UTF-8"}
    os.execve("/usr/bin/python3", ["python3", "-IB", os.path.abspath(__file__), "room", config], env)


def room(config):
    """
    No other process, no network, nobody else's memory: new ones of each, made before anything of the browser is there.
    Who waits out here cannot be seen from in there, and when it ends the whole room does.
    """
    shut(3)
    call("prctl", 1, signal.SIGKILL, 0, 0, 0)
    call("unshare", 0x20000000 | 0x40000000 | 0x08000000 | 0x04000000 | 0x02000000)  # NEWPID, NEWNET, NEWIPC, NEWUTS, NEWCGROUP
    first = os.fork()
    if first == 0:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            fcntl.ioctl(s, 0x8914, struct.pack("16sH14x", b"lo", 0x1))  # SIOCSIFFLAGS, IFF_UP: the room's own 127.0.0.1, which leads nowhere
        inside(config)
    os._exit(os.waitstatus_to_exitcode(os.waitpid(first, 0)[1]) & 0xFF)


# ── The disk ──
def walls(c, cdp):
    """A new, almost empty disk: the libraries, the fonts, the browser, his profile, the downloads folder. Then the old one is gone."""
    mount(None, "/", None, REC | PRIVATE)
    root = os.path.join(c["run"], "root")
    os.makedirs(root, exist_ok=True)
    mount("room", root, "tmpfs", NOSUID | NODEV, "size=1m,mode=755")
    at = lambda p: root + p
    libs = "/usr/lib/x86_64-linux-gnu"
    bind(libs, at(libs), RDONLY | NODEV)
    for link, to in (("/lib", "usr/lib"), ("/lib64", "usr/lib/x86_64-linux-gnu")):
        os.symlink(to, at(link))
    bind(c["engine"], at("/engine"), RDONLY | NODEV)
    if c.get("libs"):
        bind(c["libs"], at("/libs"), RDONLY | NODEV)
    if c.get("fonts"):
        bind(c["fonts"], at("/fonts"), RDONLY | NODEV | NOEXEC)
    for p in ("/etc/fonts", "/usr/share/fonts", "/usr/share/fontconfig", "/usr/share/zoneinfo"):
        if os.path.isdir(p):
            bind(p, at(p), RDONLY | NODEV | NOEXEC)
    os.makedirs(at("/etc"), exist_ok=True)
    with open(at("/etc/passwd"), "w") as f:
        f.write("browser:x:1000:1000::/profile:/none\n")
    with open(at("/etc/hosts"), "w") as f:
        f.write("127.0.0.1 localhost\n")
    bind(c["profile"], at("/profile"), NODEV | NOEXEC)
    bind(c["downloads"], at("/downloads"), NODEV | NOEXEC)
    for s in ("net.sock", "live.sock"):
        bind(os.path.join(c["run"], s), at(f"/{s}"), NODEV | NOEXEC)
    os.makedirs(at("/dev"))
    for d in ("null", "zero", "full", "random", "urandom"):
        open(at(f"/dev/{d}"), "a").close()
        mount(f"/dev/{d}", at(f"/dev/{d}"), None, BIND)
    for p, size in (("/dev/shm", c.get("shm", "512m")), ("/tmp", "128m")):
        os.makedirs(at(p))
        mount("room", at(p), "tmpfs", NOSUID | NODEV | NOEXEC, f"size={size},mode=1777")
    os.makedirs(at("/proc"))
    mount("proc", at("/proc"), "proc", NOSUID | NODEV | NOEXEC)
    os.symlink("/proc/self/fd", at("/dev/fd"))
    os.makedirs(at("/old"))
    call("pivot_root", root.encode(), at("/old").encode())
    os.chdir("/")
    call("umount2", b"/old", 2)  # MNT_DETACH
    os.rmdir("/old")
    mount(None, "/", None, REMOUNT | BIND | RDONLY | NOSUID | NODEV)


# ── What the browser may ask of the kernel ──
def fence():
    """
    The browser's own sandbox locks its pages in much tighter than this. This is for the browser around them: the
    parts of the kernel it never needs and that break-outs are made of are not there. Everything else passes.
    """
    AUDIT_X86_64, ALLOW, KILL = 0xC000003E, 0x7FFF0000, 0x80000000
    no = lambda e: 0x00050000 | e
    # mount, umount2, pivot_root, swapon/off, module and kexec loading, bpf, perf, userfaultfd, keys, ptrace, io_uring, new mount calls, setns, open_by_handle
    denied = [165, 166, 155, 167, 168, 175, 176, 313, 246, 320, 321, 298, 323, 248, 249, 250, 101, 310, 311, 425, 426, 427, 428, 429, 430, 431, 432, 433, 442, 308, 304, 303, 163, 169, 170, 171, 153]
    SOCKET, NETLINK = 41, 16
    ld = lambda k: (0x20, 0, 0, k)
    eq = lambda k, t, f: (0x15, t, f, k)
    ret = lambda k: (0x06, 0, 0, k)
    p = [ld(4), eq(AUDIT_X86_64, 1, 0), ret(KILL), ld(0), (0x35, 0, 1, 0x40000000), ret(no(38))]  # the x32 calls are not here either
    for n in denied:
        p += [eq(n, 0, 1), ret(no(1))]
    # Sockets: unix, internet (there is no network behind it), and the kernel's list of interfaces. No other kind.
    p += [eq(SOCKET, 0, 9), ld(16), eq(1, 5, 0), eq(2, 4, 0), eq(10, 3, 0), eq(NETLINK, 0, 3), ld(32), eq(0, 0, 1), ret(ALLOW), ret(no(97))]
    p += [ret(ALLOW)]
    raw = b"".join(struct.pack("HBBI", *i) for i in p)
    buf = ctypes.create_string_buffer(raw)
    prog = ctypes.create_string_buffer(struct.pack("HxxxxxxQ", len(p), ctypes.addressof(buf)))
    call("prctl", 38, 1, 0, 0, 0)  # NO_NEW_PRIVS
    call("prctl", 22, 2, prog, 0, 0)  # SECCOMP_MODE_FILTER


# ── The one door, and beside it the one for live lines ──
async def pipe(r, w):
    try:
        while data := await r.read(1 << 16):
            w.write(data)
            await w.drain()
    except (OSError, asyncio.IncompleteReadError):
        pass
    finally:
        try:
            w.close()
        except OSError:
            pass


async def door(listening, to):
    async def one(r, w):
        try:
            ur, uw = await asyncio.open_unix_connection(to)
        except OSError:
            return w.close()
        await asyncio.gather(pipe(r, uw), pipe(ur, w))

    async with await asyncio.start_server(one, sock=listening) as s:
        await s.serve_forever()


async def doors(web, live):
    await asyncio.gather(door(web, "/net.sock"), door(live, "/live.sock"))


def inside(config):
    shut(3)
    c = json.load(open(config))
    call("prctl", 1, signal.SIGKILL, 0, 0, 0)  # the room ends with whoever opened it
    cdp = socket.socket(socket.AF_UNIX)
    cdp.connect(os.path.join(c["run"], "cdp.sock"))
    web, live = (socket.create_server(("127.0.0.1", p), backlog=256) for p in (WEB, LIVE))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    walls(c, cdp)
    child = os.fork()
    if child == 0:
        # An ordinary user again, without a single right over the room it is in.
        call("unshare", 0x10000000)
        for f, v in (("setgroups", "deny"), ("uid_map", "1000 0 1"), ("gid_map", "1000 0 1")):
            with open(f"/proc/self/{f}", "w") as h:
                h.write(v)
        n = cdp.fileno()
        web.close(), live.close()
        os.dup2(n, 3), os.dup2(n, 4)
        os.set_inheritable(3, True), os.set_inheritable(4, True)
        shut(5)
        fence()
        env = {"HOME": "/profile", "TMPDIR": "/tmp", "LANG": "en_US.UTF-8", "TZ": c.get("tz", "UTC"), "PATH": "/none", "XDG_CONFIG_HOME": "/profile", "XDG_CACHE_HOME": "/tmp"}
        if c.get("libs"):
            env["LD_LIBRARY_PATH"] = "/libs"
        if c.get("fonts"):
            env["FONTCONFIG_FILE"] = "/fonts/fonts.conf"
        # It asks the one named last for its live lines (ws, wss), and for nothing else.
        ways = f"http=127.0.0.1:{WEB};https=127.0.0.1:{WEB};socks=http://127.0.0.1:{LIVE}"
        os.execve("/engine/chrome-headless-shell", ["browser", f"--proxy-server={ways}", *c["args"]], env)
    cdp.close()

    def buried(*_):
        """The first process of a room is told of everyone who ends in it. With the browser it ends itself."""
        try:
            while pid := os.waitpid(-1, os.WNOHANG)[0]:
                if pid == child:
                    os._exit(0)
        except ChildProcessError:
            os._exit(0)

    signal.signal(signal.SIGCHLD, buried)
    buried()  # one that ended before this was set
    asyncio.run(doors(web, live))


if __name__ == "__main__":
    {"enter": enter, "room": room}[sys.argv[1]](sys.argv[2])

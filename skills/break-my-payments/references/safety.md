# How the run is kept safe

The runner refuses to start, or marks attacks "not tested", unless all of this holds.

**Nothing starts unannounced.** The first call to the runner prints a plan and a code, and starts nothing belonging to the app. The attacks start only when that code is passed back with `--confirm`. A changed map or a changed choice of attacks is a new plan with a new code. The script cannot see whether a person read the plan, so whoever runs it must show it.

**Only this machine.** The target must be localhost, 127.0.0.1, ::1 or a `.test` name that points to this machine.

**No live keys.** The environment and every `.env` file in the app's folder are searched for `sk_live_`, `rk_live_` and `pk_live_`. One match refuses the run. The message gives the name and line, never the key.

**The app cannot reach a real provider.** The app is a separate process. It is started like this:

1. It gets a new environment with only basic settings, fake keys and the address of the fake provider. Keys and proxies in your shell are not passed on.
2. It runs under a block that refuses every connection leaving the machine, not only those to Stripe and Paystack:
   - macOS: the system's own `sandbox-exec`. It covers every language and every child process.
   - Linux: the runner starts itself again in an empty network, made with `unshare` and `ip`. It covers every language and every child process. See [On Linux](#on-linux).
   - Anything else, such as Windows, or Linux without those two commands: the run is refused.
3. Before the app starts, a test program tries to connect to a reserved address that belongs to nobody. If it is not refused, nothing is run.
4. One ordinary purchase must arrive at the fake provider. If it does not, the app was not redirected, and all eight attacks are "not tested".

**The database is a copy.** The file is copied without being opened by a database program, or a Postgres database is copied with `pg_dump`. Every attack starts from its own fresh copy. The app must be told to use the copy, or the run is refused. A Postgres server must be on this machine, and a `.test` name for it must point here. On macOS the app is also blocked from writing to the original file. If the original changes during a run, the report says so.

**Nothing is left behind.** The runner keeps a list of what it makes: the processes, the database copies and the temporary folder. It takes them away when the run ends, when it is stopped (Ctrl-C, SIGTERM, a closed terminal) and when it crashes. The app is asked to stop first and forced after 3 seconds. Everything the app started carries a mark of this run in its environment, so a process that has cut itself loose is found too. Nothing else is touched: not another run, not a database that only looks like a copy. What cannot be removed is named, with the command that removes it. `kill -9` and a power cut cannot be caught. A process that cuts itself loose and also wipes its environment, before the runner has seen it, is not found.

**What this does not cover.** The app can read the files you can read, unless the map sets `confine` (see [map.md](map.md)). Use that for code you did not write. On macOS the app can still reach other things on this machine, such as Redis, a queue or a local mail server. If it uses any, start separate ones for the run and point the map at them. On Linux it can reach none of them over the network, so an app that needs one will not start or will fail its ordinary purchase. Programs that listen on a Unix socket file can still be reached on both.

## On Linux

**What it needs.** `unshare` (package util-linux, usually there already) and `ip` (package iproute2: `sudo apt install iproute2` on Debian and Ubuntu). If one is missing, the refusal names it.

**Postgres.** Nothing on the machine can be reached from an empty network, not even its own database. So one way through is opened, to the one Postgres address that passed the safety gate, and only if the map uses Postgres. It is a small relay: a port inside the network, a private Unix socket, and a program outside that always connects to that one address. The app cannot choose another.

**Ubuntu 23.10 and newer.** AppArmor stops ordinary programs from setting up such a network, and the runner then refuses and says so. Leave that protection on. Ubuntu's own way to allow one program is an AppArmor profile with the `userns,` rule, described in the [24.04 release notes](https://documentation.ubuntu.com/release-notes/24.04/) under "Unprivileged user namespace restrictions". Here that program is `/usr/bin/unshare`. Only an administrator can add it, and every program on the machine could then use `unshare` the same way, so do this on a virtual machine kept for testing. Do not add it for the user: explain this and let them decide.

**What was tested.** Ubuntu 24.04 with Node 22 and Postgres 16. No other Linux system has been tried.

## If the app has no setting for the provider's address

- **Node:** nothing to do. A small script loaded before the app sends calls for `api.stripe.com` and `api.paystack.co` to the fake provider, for the Stripe package, `https` and `fetch`.
- **Other languages:** the libraries can be pointed elsewhere in one line, such as `stripe.api_base = os.environ["STRIPE_API_BASE"]` in Python. Ask the user first, or copy the app to a temporary folder, add the line there, and point `dir` at the copy. Say that you did.
- If neither works, do not run the attacks. Report them as not tested.

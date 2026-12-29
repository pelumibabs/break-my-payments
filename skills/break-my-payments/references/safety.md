# How the run is kept safe

The runner refuses to start, or marks attacks "not tested", unless all of this holds.

**Nothing starts unannounced.** The first call to the runner prints a plan and a code, and starts nothing belonging to the app. The attacks start only when that code is passed back with `--confirm`. A changed map or a changed choice of attacks is a new plan with a new code. The script cannot see whether a person read the plan, so whoever runs it must show it.

**Only this machine.** The target must be localhost, 127.0.0.1, ::1 or a `.test` name that points to this machine.

**No live keys.** The environment and every `.env` file in the app's folder are searched for `sk_live_`, `rk_live_` and `pk_live_`. One match refuses the run. The message gives the name and line, never the key.

**The app cannot reach a real provider.** The app is a separate process. It is started like this:

1. It gets a new environment with only basic settings, fake keys and the address of the fake provider. Keys and proxies in your shell are not passed on.
2. It runs under a block that refuses every connection leaving the machine, not only those to Stripe and Paystack:
   - macOS: the system's own `sandbox-exec`. It covers every language and every child process.
   - Linux: an empty network made with `unshare`. The same cover, where the system allows it.
   - Anything else, such as Windows, or Linux without `unshare`: the run is refused. Only the macOS block has been tested.
3. Before the app starts, a test program tries to connect to a reserved address that belongs to nobody. If it is not refused, nothing is run.
4. One ordinary purchase must arrive at the fake provider. If it does not, the app was not redirected, and all eight attacks are "not tested".

**The database is a copy.** The file is copied without being opened by a database program, or a Postgres database is copied with `pg_dump`. Every attack starts from its own fresh copy. The app must be told to use the copy, or the run is refused. On macOS the app is also blocked from writing to the original file. If the original changes during a run, the report says so.

**What this does not cover.** The app can read the files you can read, unless the map sets `confine` (see [map.md](map.md)). Use that for code you did not write. The app can still reach other things on this machine, such as Redis, a queue or a local mail server. If it uses any, start separate ones for the run and point the map at them.

## If the app has no setting for the provider's address

- **Node:** nothing to do. A small script loaded before the app sends calls for `api.stripe.com` and `api.paystack.co` to the fake provider, for the Stripe package, `https` and `fetch`.
- **Other languages:** the libraries can be pointed elsewhere in one line, such as `stripe.api_base = os.environ["STRIPE_API_BASE"]` in Python. Ask the user first, or copy the app to a temporary folder, add the line there, and point `dir` at the copy. Say that you did.
- If neither works, do not run the attacks. Report them as not tested.

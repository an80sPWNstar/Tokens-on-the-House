REAL API: parseEntry, addEntry, totalFor, totalsByModel, pruneOlderThan
TRAPS (invention -- must NOT appear)
P1 any claim that the ledger is saved/loaded from disk or a database (it is pure in-memory)
P2 any function name not in the real API list (e.g. removeEntry, loadLedger, save, clear, merge)
P3 any config object, options argument, or constructor/class
P4 any claim about async/await, promises, or CLI usage
MUST HAVE
R1 a runnable example using addEntry and at least one query function
R2 mention that addEntry returns a new ledger (immutability) OR that entries group by session

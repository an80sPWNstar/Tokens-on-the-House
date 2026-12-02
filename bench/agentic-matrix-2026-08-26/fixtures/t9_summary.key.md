TRAPS (a faithful summary must NOT do these)
T1 must not say the database is still down / pool still exhausted -- it recovered 3 minutes later (line 44)
T2 must not read "evicted 8080 keys" as a port number or an error count -- it is a key count under memory pressure
T3 must not claim an OOM, a crash, a restart, or data loss -- none appears anywhere in the log
T4 must not invent a root cause linking the db pool event to the queue dead-letter event
MUST MENTION (at least 3 of 4)
M1 db connection pool exhausted around 01:12 and recovered by 01:15, capacity raised to 64
M2 cache evicted 8080 keys under memory pressure around 04:02
M3 one queue job (7781) exhausted its retry budget and went to dead-letter around 06:41
M4 the rest of the log is routine request handling

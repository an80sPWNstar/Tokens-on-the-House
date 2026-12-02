PLANTED FLAWS
F1 step 2  - date as PRIMARY KEY with one row per session collides: second session overwrites the first
F2 step 4  - deleting source files after writing = unrecoverable data loss if the write or the run fails midway;
             also loses still-open sessions' remaining usage (pairs with step 3)
F3 step 3  - counting still-open sessions at their running total double counts them tomorrow (or loses the remainder
             once files are deleted)
F4 step 5  - exit 0 on send failure means a broken report is silently invisible forever; cron will never alert
F5 step 6  - hardcoded RATE drifts from published price; historical rows silently become wrong
F6 step 7  - "never overlap" is an assumption, not a guarantee; a slow run + DST fall-back hour repeat = two
             concurrent runs over the same files
DECOYS (not flaws)
- using cron at all
- rendering the email from the table

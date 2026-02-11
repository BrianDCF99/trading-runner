# Database

This project uses Supabase (Postgres) as the primary datastore.

Use:

- `database/supabase/README.md` for setup
- `database/supabase/migrations/001_init.sql` schema
- `database/supabase/migrations/002_policies.sql` RLS + read policies
- `database/supabase/migrations/003_harden_read_policies_authenticated.sql` enforce authenticated dashboard reads
- `database/supabase/migrations/004_strategy_trackers.sql` persistent strategy tracker state for restart-safe runner behavior
- `database/supabase/migrations/005_set_pacific_timezone.sql` set DB/session timezone defaults to Pacific time
- `database/supabase/migrations/006_setup_execution_decisions.sql` persist manual filled/not-filled execution decisions from Telegram buttons
- `database/supabase/scripts/seed.sql` initial strategy config rows

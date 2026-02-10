# Database

This project uses Supabase (Postgres) as the primary datastore.

Use:

- `database/supabase/README.md` for setup
- `database/supabase/migrations/001_init.sql` schema
- `database/supabase/migrations/002_policies.sql` RLS + read policies
- `database/supabase/migrations/003_harden_read_policies_authenticated.sql` enforce authenticated dashboard reads
- `database/supabase/scripts/seed.sql` initial strategy config rows

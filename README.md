# Classtra (forma-crm)

School management for Algerian schools: students, courses, groups, attendance, payments, teacher pay.
React + Vite in `client/`, Supabase (Postgres, Edge Functions) in `supabase/`, hosted on Vercel.

```
pnpm install
pnpm dev         # the app, on localhost
pnpm check       # types
pnpm test:lib    # calculations, import, dates, colours
pnpm test:db     # every migration in an in-memory Postgres, then what each role can see and do
pnpm build
```

- **Database:** `supabase/migrations`, in order. The rules live there, not in the screens: a rule the
  browser alone enforces is not a rule. Never edit a migration already applied; add one.
- **Release:** migrations on the live database first, then the Edge Functions they need, then the merge
  into `main`, which Vercel publishes. Then run `supabase/tests/verify_live.sql`: every row must say OK.
- **Backups:** `.github/workflows/backup.yml`, every Monday: the database and both document buckets, encrypted.
- **By hand, in the SQL editor:** `supabase/renewals.sql` (subscriptions), `supabase/duplicates.sql` (students enrolled twice).

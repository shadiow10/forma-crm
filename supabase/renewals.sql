-- Who to chase, and who to renew. Paste in the Supabase SQL editor (service role: RLS does not apply).
-- Soonest first. "à relancer" and "expirée" are the ones to act on today.
--
-- To renew, take the id from this list:
--   update schools set billing = 'monthly', paid_until = greatest(paid_until, private.today()) + interval '1 month' where id = 3;
--   update schools set billing = 'yearly',  paid_until = greatest(paid_until, private.today()) + interval '1 year'  where id = 3;
-- (or from /equipe). billing too: left on 'trial', the school would keep only 3 days of grace.
-- greatest(...) so a school that let its subscription lapse pays from today, not from an old date.

select
  s.id,
  s.name,
  coalesce(s.billing, '—') as formule,
  s.paid_until,
  case
    when s.paid_until is null then 'jamais facturée'
    when private.today() <= s.paid_until then 'à jour'
    when private.today() <= s.paid_until + g.days then 'à relancer'   -- échue, encore modifiable
    else 'expirée'                                             -- lecture seule
  end as etat,
  case when s.paid_until is not null and private.today() <= s.paid_until
       then s.paid_until - private.today() end as jours_restants,
  case
    when s.paid_until is null or private.today() <= s.paid_until then null
    else greatest(s.paid_until + g.days - private.today(), 0)
  end as jours_avant_blocage,
  d.full_name as directeur,
  d.email,
  o.phone,
  o.plan
from schools s
cross join lateral (select case when s.billing = 'trial' then 3 else 15 end as days) g -- grace, as private.is_frozen
left join lateral (
  select m.full_name, m.email from school_members m
  where m.school_id = s.id and m.role = 'director'
  order by m.created_at limit 1
) d on true
left join lateral (
  select o.phone, o.plan from orders o
  where o.school_id = s.id
  order by o.id desc limit 1
) o on true
where not s.is_demo
order by s.paid_until nulls last, s.id;

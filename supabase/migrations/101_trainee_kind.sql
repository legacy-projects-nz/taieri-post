-- Second person in the van can be a trainee or a second driver (two drivers, not training)
alter table shifts add column if not exists trainee_kind text check (trainee_kind in ('trainee','second'));

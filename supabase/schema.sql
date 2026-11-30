-- =============================================================
-- Le Havre des Cimes — schéma Supabase
-- À exécuter dans Supabase > SQL Editor > New query > Run (ré-exécutable sans erreur)
-- =============================================================

-- ---------- Tables ----------

-- Une seule ligne (id = 1) : la cagnotte, stockée en PA (1 PO = 100 PA)
create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  pot_pa int not null default 1000 check (pot_pa >= 0),
  updated_at timestamptz not null default now()
);
insert into public.settings (id, pot_pa) values (1, 1000) on conflict (id) do nothing;

-- Un "screen" = une énigme de la chasse, avec UNE image source (bucket privé "sources")
create table if not exists public.screens (
  id uuid primary key default gen_random_uuid(),
  position int not null default 0,
  solved boolean not null default false,
  source_path text not null,
  created_at timestamptz not null default now()
);

-- Les "vues" d'un screen = des cadrages (zoom + centre) de l'image source.
-- position 0 = vignette (toujours visible), position >= 1 = indices.
-- Cadrage ACTUEL (zoom, cx, cy, image_path) = ce que voient les joueurs.
-- Cadrage DE DÉPART (start_*) = référence mémorisée, restaurée par la réinitialisation.
-- image_path / start_image_path = images recadrées générées dans le bucket public "screens".
create table if not exists public.screen_views (
  id uuid primary key default gen_random_uuid(),
  screen_id uuid not null references public.screens(id) on delete cascade,
  position int not null default 0,
  visible boolean not null default false,
  zoom double precision not null default 1,
  cx double precision not null default 0.5,
  cy double precision not null default 0.5,
  image_path text not null,
  start_zoom double precision not null default 1,
  start_cx double precision not null default 0.5,
  start_cy double precision not null default 0.5,
  start_image_path text not null,
  created_at timestamptz not null default now()
);
create index if not exists screen_views_screen_idx on public.screen_views (screen_id, position);

-- ---------- Sécurité (RLS) ----------
-- Public (anon) : lecture seule, et seulement les vues visibles.
-- Admin (utilisateur connecté) : tout.
-- IMPORTANT : désactiver les inscriptions publiques dans Authentication > Sign In / Providers.

alter table public.settings enable row level security;
alter table public.screens enable row level security;
alter table public.screen_views enable row level security;

drop policy if exists "settings lecture publique" on public.settings;
create policy "settings lecture publique" on public.settings
  for select to anon, authenticated using (true);
drop policy if exists "settings modif admin" on public.settings;
create policy "settings modif admin" on public.settings
  for update to authenticated using (true) with check (true);

drop policy if exists "screens lecture publique" on public.screens;
create policy "screens lecture publique" on public.screens
  for select to anon, authenticated using (true);
drop policy if exists "screens gestion admin" on public.screens;
create policy "screens gestion admin" on public.screens
  for all to authenticated using (true) with check (true);

drop policy if exists "vues visibles pour le public" on public.screen_views;
create policy "vues visibles pour le public" on public.screen_views
  for select to anon using (visible);
drop policy if exists "vues gestion admin" on public.screen_views;
create policy "vues gestion admin" on public.screen_views
  for all to authenticated using (true) with check (true);

-- ---------- Fonctions (admin uniquement) ----------

-- Cagnotte : atomique, jamais sous 0
create or replace function public.adjust_pot(delta int)
returns int language sql as $$
  update public.settings
     set pot_pa = greatest(0, pot_pa + delta), updated_at = now()
   where id = 1
  returning pot_pa;
$$;

create or replace function public.set_pot(value int)
returns int language sql as $$
  update public.settings
     set pot_pa = greatest(0, value), updated_at = now()
   where id = 1
  returning pot_pa;
$$;

-- Réinitialisation de l'évènement :
-- plus aucun screen résolu, indices cachés (sauf la vignette), cadrages remis au départ
create or replace function public.reset_event()
returns void language sql as $$
  update public.screens set solved = false where id is not null;
  update public.screen_views
     set visible = (position = 0),
         zoom = start_zoom, cx = start_cx, cy = start_cy,
         image_path = start_image_path
   where id is not null;
$$;

revoke execute on function public.adjust_pot(int) from public, anon;
revoke execute on function public.set_pot(int) from public, anon;
revoke execute on function public.reset_event() from public, anon;
grant execute on function public.adjust_pot(int) to authenticated;
grant execute on function public.set_pot(int) to authenticated;
grant execute on function public.reset_event() to authenticated;

-- ---------- Temps réel ----------

do $$
declare t text;
begin
  foreach t in array array['settings', 'screens', 'screen_views'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------- Stockage des images ----------

-- "screens" : public (images recadrées montrées aux joueurs)
-- "sources" : PRIVÉ (images originales, que seul l'admin peut lire)
insert into storage.buckets (id, name, public) values ('screens', 'screens', true)
on conflict (id) do nothing;
insert into storage.buckets (id, name, public) values ('sources', 'sources', false)
on conflict (id) do nothing;

-- L'admin peut tout faire sur les deux buckets (remove() exige select + delete).
drop policy if exists "admin storage select" on storage.objects;
create policy "admin storage select" on storage.objects
  for select to authenticated using (bucket_id in ('screens', 'sources'));
drop policy if exists "admin storage insert" on storage.objects;
create policy "admin storage insert" on storage.objects
  for insert to authenticated with check (bucket_id in ('screens', 'sources'));
drop policy if exists "admin storage update" on storage.objects;
create policy "admin storage update" on storage.objects
  for update to authenticated using (bucket_id in ('screens', 'sources'));
drop policy if exists "admin storage delete" on storage.objects;
create policy "admin storage delete" on storage.objects
  for delete to authenticated using (bucket_id in ('screens', 'sources'));

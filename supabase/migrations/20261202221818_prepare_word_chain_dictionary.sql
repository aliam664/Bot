create table public.uhm_chain_dictionary(word text primary key, source text not null default 'Lilak Apache-2.0 commit 4f1f426113e764ea099865232fd5e0fa34563c60', check (char_length(word) between 2 and 40));
alter table public.uhm_chain_dictionary enable row level security;
revoke all on public.uhm_chain_dictionary from public,anon,authenticated;
grant select on public.uhm_chain_dictionary to service_role;
create table public.uhm_chain_dictionary_import(source text primary key,request_id bigint not null,requested_at timestamptz not null default now(), imported_at timestamptz, imported_rows int);
alter table public.uhm_chain_dictionary_import enable row level security;
revoke all on public.uhm_chain_dictionary_import from public,anon,authenticated;
insert into public.uhm_chain_dictionary_import(source,request_id) values ('lexicon',net.http_get(url:='https://raw.githubusercontent.com/b00f/lilak/4f1f426113e764ea099865232fd5e0fa34563c60/src/data/lexicon',timeout_milliseconds:=30000)),('dic_users',net.http_get(url:='https://raw.githubusercontent.com/b00f/lilak/4f1f426113e764ea099865232fd5e0fa34563c60/src/data/dic_users',timeout_milliseconds:=30000));

-- Add a controlled review trail to broker setup requests.
begin;

alter table public.broker_connection_requests
  add column if not exists review_note text,
  add column if not exists reviewed_by uuid references auth.users(id) on delete set null,
  add column if not exists reviewed_at timestamptz;

alter table public.broker_connection_requests
  drop constraint if exists broker_connection_requests_review_note_check;
alter table public.broker_connection_requests
  add constraint broker_connection_requests_review_note_check
  check (review_note is null or char_length(review_note) <= 500);

comment on column public.broker_connection_requests.reviewed_by is
  'Authenticated reviewer user ID. Review does not establish a broker connection.';
comment on column public.broker_connection_requests.review_note is
  'Non-secret operator note. Never store credentials or account passwords here.';

commit;

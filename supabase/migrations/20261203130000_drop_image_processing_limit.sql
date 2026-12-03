-- Background removal was removed, so its per-user rate limit is no longer used.
drop function if exists public.consume_image_processing_quota();
drop table if exists public.image_processing_requests;

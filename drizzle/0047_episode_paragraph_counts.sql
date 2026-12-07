-- A source paragraph is one line with content after String#trim().
-- Match both CR/LF separators and the ECMAScript whitespace set.
CREATE FUNCTION count_episode_body_paragraphs(body text) RETURNS integer
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT regexp_count(coalesce(body, '') COLLATE "C",
    $paragraph$[^\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF][^\r\n]*$paragraph$);
$function$;
--> statement-breakpoint
ALTER TABLE "episodes" ADD COLUMN "body_paragraph_count" integer
  GENERATED ALWAYS AS (count_episode_body_paragraphs("normalized_text_ja")) STORED NOT NULL;
--> statement-breakpoint
ALTER TABLE "translations" ADD COLUMN "body_paragraph_count" integer
  GENERATED ALWAYS AS (count_episode_body_paragraphs("translated_text")) STORED NOT NULL;

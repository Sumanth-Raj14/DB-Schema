/* Written by RECORD=1 node scripts/verify-translate.mjs: what translations that gave
 * the right rows on each real database were made of. Anything else gets a note. */
const set = (words) => new Set(words.trim().split(/\s+/));
export const SEEN = {
duckdb: set(`
.conflict_action .distinct_on .filter .from_clause .lateral .using aggregate_function at_time_zone concat create_sequence except extract from>alias
from>pivot i_like int_div interval last_day logical_or on_conflict ordered str_position string_agg timestamp_trunc try_cast tuple unnest values
`),
mysql: set(`
.ignore .is_replace .lateral .table_joins .using day_of_week except extract group_concat interval last_day on_conflict str_position
`),
postgresql: set(`
.fetch .from_clause .lateral .using GeneratedAsIdentity at_time_zone concat except extract i_like interval merge on_conflict ordered regexp_like
str_position string_agg timestamp_trunc tuple values var when whens
`),
sqlite: set(`
.conflict_action .filter .from_clause .using concat except group_concat if_func json_extract on_conflict ordered str_position tuple
`),
tsql: set(`
.fetch .from_clause .using except if_func json_value merge month parameter string_agg tuple values var when whens with_table_hint within_group year
`),
};

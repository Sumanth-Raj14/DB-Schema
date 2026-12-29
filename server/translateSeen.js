/* Written by RECORD=1 node scripts/verify-translate.mjs: what translations that gave
 * the right rows on each real database were made of. Anything else gets a note. */
const set = (words) => new Set(words.trim().split(/\s+/));
export const SEEN = {
duckdb: set(`
.conflict_action .distinct_on .filter .from_clause .lateral .returning .using .windows ComputedColumn aggregate_function any_value array_agg
array_func array_length bitwise_and_agg bitwise_or_agg ceil concat create_index create_sequence except extract floor from>alias i_like int_div
intersect interval json_array_length json_extract json_keys json_object last_day lateral ln log logical_and logical_or merge mode n_tile null_safe_eq
null_safe_neq on_conflict ordered sqrt stddev_pop stddev_samp str_position string_agg subscript timestamp_trunc to_json try_cast tuple unnest values
var var_pop var_samp when whens
`),
mysql: set(`
.ignore .is_replace .lateral .table_joins .using .windows ceil char_func collation day_of_week day_of_year except extract floor from>alias
group_concat intersect interval j_s_o_n_array j_s_o_n_array_agg j_s_o_n_column_def j_s_o_n_schema j_s_o_n_table json_extract json_keys json_object
last_day ln log n_tile null_safe_eq on_conflict quarter rollup sqrt stddev_pop stddev_samp str_position tuple var_samp year
`),
postgresql: set(`
.fetch .filter .from_clause .lateral .returning .using .windows ComputedColumn GeneratedAsIdentity aggregate_function array_agg at_time_zone
bitwise_and_agg bitwise_or_agg ceil concat create_index except extract floor from>alias from>literal i_like intersect interval json_extract_path
json_extract_scalar json_object ln logical_or merge mode null_safe_eq on_conflict ordered overlay regexp_i_like regexp_like stddev_pop stddev_samp
str_position string_agg subscript timestamp_trunc tuple unnest values var var_pop var_samp when whens within_group
`),
sqlite: set(`
.conflict_action .filter .from_clause .returning .using .windows ComputedColumn aggregate_function ceil concat create_index except floor from>alias
from>function glob group_concat intersect json_array_length json_extract json_object ln log mod_func n_tile null_safe_eq null_safe_neq on_conflict
ordered sqrt str_position tuple values
`),
tsql: set(`
.fetch .from_clause .from_joins .using .windows ComputedColumn aggregate_function ceil collation create_index except floor from>alias
from>open_j_s_o_n intersect json_object json_query json_value ln log merge month n_tile null_safe_eq null_safe_neq open_j_s_o_n
open_j_s_o_n_column_def parameter query_option sqrt string_agg try_cast tuple values var when whens with_table_hint within_group year
`),
};

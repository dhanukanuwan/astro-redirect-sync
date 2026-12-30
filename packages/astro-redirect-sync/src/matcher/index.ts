/**
 * Redirection's URL matching, for use outside WordPress.
 *
 * Derived from the Redirection plugin by John Godley
 * (https://redirection.me, GPL-3.0-or-later), version 5.10.1: the classes in
 * its `models/url/` folder, `Red_Regex` and `Red_Item::get_match()`. Each
 * function names the PHP it follows. When Redirection changes one, change
 * this to match, and let the parity tests confirm it.
 */
export { compileRules, hasRule, matchRule, type RuleIndex } from './compile.js';
export { sanitizeLocation } from './location.js';
export type { CompileOptions, MatchOptions, QueryMode, RedirectRule, RuleMatch } from './types.js';

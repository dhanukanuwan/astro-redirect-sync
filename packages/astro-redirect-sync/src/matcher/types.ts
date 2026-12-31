/**
 * How a rule treats the query string. These are Redirection's own values
 * (`Red_Source_Flags::QUERY_*`). In Redirection 5.x `exactorder` matches like
 * `exact`.
 */
export type QueryMode = 'exact' | 'exactorder' | 'ignore' | 'pass';

/**
 * One redirect rule, as the WordPress plugin sends it: an enabled Redirection
 * rule that matches on the URL alone and redirects to a URL, with its flags
 * already resolved against the site-wide defaults.
 */
export interface RedirectRule {
	/** Redirection's rule ID. */
	id: number;
	/** The source as stored in Redirection (its `url` column). */
	source: string;
	/** Redirection's lookup key for the rule (its `match_url` column); `regex` for regex rules. */
	key: string;
	/** Where the rule redirects to, before any regex replacement. */
	target: string;
	/** HTTP status, 300–399. Redirection offers 301, 302, 303, 304, 307 and 308. */
	status: number;
	regex: boolean;
	ignoreCase: boolean;
	ignoreTrailing: boolean;
	query: QueryMode;
}

/** The redirect to send for a request. */
export interface RuleMatch {
	/** The `Location` value, cleaned as WordPress cleans it. */
	location: string;
	status: number;
	/** The rule that fired. */
	ruleId: number;
}

export interface MatchOptions {
	/**
	 * When no rule matches a request with a query string, try the rules again
	 * with the request's extra parameters set aside, and carry those
	 * parameters to the target. Off by default, which is Redirection's own
	 * behavior: with an exact query match, `/old/?utm_source=x` does not
	 * match a rule for `/old/`.
	 */
	forwardQueryOnMiss?: boolean;
}

export interface CompileOptions {
	/** Told about rules that can't be used, such as a regex JavaScript can't compile. */
	onWarning?: (message: string, ruleId: number) => void;
}

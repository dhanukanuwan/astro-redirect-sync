<?php
/**
 * Stubs for PHPStan: the parts of Redirection's API that the parity harness calls, with the
 * types from Redirection's own PHPDoc. Checked against Redirection 5.10.1. Never loaded at run time.
 *
 * @package WPDoctor\AstroHeadlessBridge
 */

/**
 * A redirect rule.
 *
 * @phpstan-type RedirectData array{
 *     id?: int,
 *     url?: string,
 *     match_url?: string,
 *     match_data?: string,
 *     regex?: bool|int,
 *     action_data?: string,
 *     action_code?: int,
 *     action_type?: string,
 *     match_type?: string,
 *     title?: string,
 *     last_access?: string|int,
 *     last_count?: int,
 *     status?: string,
 *     position?: int,
 *     group_id?: int
 * }
 */
class Red_Item {
	/**
	 * @var Red_Source_Flags|null
	 */
	public $source_flags = null;

	/**
	 * @param RedirectData|stdClass|null $values Values.
	 */
	public function __construct( $values = null ) {}

	/**
	 * @param Red_Item $first  First rule.
	 * @param Red_Item $second Second rule.
	 * @return int
	 */
	public static function sort_urls( $first, $second ) {}

	/**
	 * @param string       $requested_url The URL being requested (decoded).
	 * @param string|false $original_url  The URL being requested (not decoded).
	 * @return Red_Action|false
	 */
	public function get_match( $requested_url, $original_url = false ) {}

	/**
	 * @return int
	 */
	public function get_id() {}

	/**
	 * @return string
	 */
	public function get_match_url() {}
}

/**
 * A rule's source flags.
 *
 * @phpstan-type QueryType 'ignore'|'exact'|'pass'|'exactorder'
 * @phpstan-type FlagsJson array{
 *     flag_query: QueryType,
 *     flag_case: bool,
 *     flag_trailing: bool,
 *     flag_regex: bool
 * }
 */
class Red_Source_Flags {
	/**
	 * @param array<string, mixed>|null $json JSON object.
	 */
	public function __construct( $json = null ) {}

	/**
	 * @return bool
	 */
	public function is_ignore_trailing() {}

	/**
	 * @return bool
	 */
	public function is_ignore_case() {}

	/**
	 * @return bool
	 */
	public function is_regex() {}

	/**
	 * @return bool
	 */
	public function is_query_exact_order() {}

	/**
	 * @return FlagsJson
	 */
	public function get_json() {}
}

/**
 * A URL as Redirection stores it for matching.
 */
class Red_Url_Match {
	/**
	 * @param string $url The URL to match.
	 */
	public function __construct( $url ) {}

	/**
	 * @return string
	 */
	public function get_url() {}

	/**
	 * @return string
	 */
	public function get_url_with_params() {}
}

/**
 * The URL being requested.
 */
class Red_Url_Request {
	/**
	 * @param string $url URL.
	 */
	public function __construct( $url ) {}

	/**
	 * @return string
	 */
	public function get_original_url() {}

	/**
	 * @return string
	 */
	public function get_decoded_url() {}

	/**
	 * @return bool
	 */
	public function is_valid() {}
}

/**
 * What a matched rule does.
 */
abstract class Red_Action {
	/**
	 * @return int
	 */
	public function get_code() {}

	/**
	 * @return string|null
	 */
	public function get_target() {}
}

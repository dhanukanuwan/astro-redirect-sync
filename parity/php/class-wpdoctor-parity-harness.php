<?php
/**
 * The parity harness's PHP side. See run.php.
 *
 * @package WPDoctor\AstroHeadlessBridge
 */

/**
 * Answers the corpus as Redirection's front end would, without its database: rows are built
 * in memory, selected and sorted as Red_Item::get_for_matched_url() selects them, and tried
 * with Red_Item::get_match(). Nothing is written and no hits are counted.
 *
 * @phpstan-type ParityFlags array{flag_regex: bool, flag_case: bool, flag_trailing: bool, flag_query: string}
 * @phpstan-type ParityRule array{id: int, source: string, target: string, code: int, flags: ParityFlags}
 * @phpstan-type ParityCorpus array{sets: list<list<ParityRule>>, urls: list<string>}
 * @phpstan-type ParityRow array{id: int, url: string, match_url: string, match_data: string, regex: int, action_type: string, action_code: int, action_data: string, match_type: string, status: string, position: int, group_id: int}
 * @phpstan-type ParityResolved array{id: int, source: string, key: string, target: string, status: int, regex: bool, ignoreCase: bool, ignoreTrailing: bool, query: string}
 * @phpstan-type ParityAnswer array{int, int, string}|null
 */
final class WPDoctor_Parity_Harness {
	/**
	 * Reads the corpus, answers every URL for every rule set and prints the results.
	 *
	 * @param array $args Arguments after the file name: the corpus path.
	 * @phpstan-param array<mixed> $args
	 * @return void
	 */
	public static function main( array $args ) {
		if ( ! class_exists( 'Red_Item' ) ) {
			WP_CLI::error( 'Redirection is not active.' );
		}

		$corpus_file = isset( $args[0] ) && is_string( $args[0] ) ? $args[0] : '';
		$contents    = is_readable( $corpus_file ) ? file_get_contents( $corpus_file ) : false; // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- A local file written by parity/run.mjs.
		$corpus      = false === $contents ? null : self::corpus( json_decode( $contents, true ) );
		if ( null === $corpus ) {
			WP_CLI::error( "Can't read the corpus at {$corpus_file}." );
		}

		// No hits, no logs, whatever else is hooked in.
		remove_all_actions( 'redirection_visit' );
		remove_all_actions( 'redirection_matched' );

		$sets = array();
		foreach ( $corpus['sets'] as $rules ) {
			$sets[] = self::set( $rules, $corpus['urls'] );
		}

		// Redirection 5.10 can load a refactored code tree (REDIRECTION_REFACTOR), which serves the
		// old class names as aliases of namespaced classes. Report the class that answered.
		$item_class = ( new ReflectionClass( 'Red_Item' ) )->getName();

		$results = array(
			'redirection' => defined( 'REDIRECTION_VERSION' ) ? REDIRECTION_VERSION : 'unknown',
			'php'         => PHP_VERSION,
			'refactor'    => 'Red_Item' !== $item_class,
			'item_class'  => $item_class,
			'sets'        => $sets,
		);

		WP_CLI::line( '---WPDOCTOR-PARITY-BEGIN---' );
		WP_CLI::line( (string) wp_json_encode( $results ) );
		WP_CLI::line( '---WPDOCTOR-PARITY-END---' );
	}

	/**
	 * The corpus that parity/corpus.mjs wrote, checked as it is read.
	 *
	 * @param mixed $data Decoded JSON.
	 * @return ParityCorpus|null Null when the data does not have the corpus's shape.
	 */
	private static function corpus( $data ) {
		if ( ! is_array( $data ) || ! isset( $data['sets'], $data['urls'] ) || ! is_array( $data['sets'] ) || ! is_array( $data['urls'] ) ) {
			return null;
		}

		$urls = array();
		foreach ( $data['urls'] as $url ) {
			if ( ! is_string( $url ) ) {
				return null;
			}
			$urls[] = $url;
		}

		$sets = array();
		foreach ( $data['sets'] as $set ) {
			if ( ! is_array( $set ) || ! isset( $set['rules'] ) || ! is_array( $set['rules'] ) ) {
				return null;
			}
			$rules = array();
			foreach ( $set['rules'] as $rule ) {
				$rule = self::rule( $rule );
				if ( null === $rule ) {
					return null;
				}
				$rules[] = $rule;
			}
			$sets[] = $rules;
		}

		return array(
			'sets' => $sets,
			'urls' => $urls,
		);
	}

	/**
	 * One corpus rule, checked as it is read.
	 *
	 * @param mixed $data Decoded JSON.
	 * @return ParityRule|null Null when the data does not have a rule's shape.
	 */
	private static function rule( $data ) {
		if ( ! is_array( $data ) ) {
			return null;
		}

		$id     = $data['id'] ?? null;
		$source = $data['source'] ?? null;
		$target = $data['target'] ?? null;
		$code   = $data['code'] ?? null;
		$flags  = $data['flags'] ?? null;
		if ( ! is_int( $id ) || ! is_string( $source ) || ! is_string( $target ) || ! is_int( $code ) || ! is_array( $flags ) ) {
			return null;
		}

		$flag_regex    = $flags['flag_regex'] ?? null;
		$flag_case     = $flags['flag_case'] ?? null;
		$flag_trailing = $flags['flag_trailing'] ?? null;
		$flag_query    = $flags['flag_query'] ?? null;
		if ( ! is_bool( $flag_regex ) || ! is_bool( $flag_case ) || ! is_bool( $flag_trailing ) || ! is_string( $flag_query ) ) {
			return null;
		}

		return array(
			'id'     => $id,
			'source' => $source,
			'target' => $target,
			'code'   => $code,
			'flags'  => array(
				'flag_regex'    => $flag_regex,
				'flag_case'     => $flag_case,
				'flag_trailing' => $flag_trailing,
				'flag_query'    => $flag_query,
			),
		);
	}

	/**
	 * One rule set: the rules as Redirection resolved them, and its answer for each URL.
	 *
	 * @param array $rules Rules, in the set's order.
	 * @param array $urls  URLs to answer.
	 * @phpstan-param list<ParityRule> $rules
	 * @phpstan-param list<string> $urls
	 * @return array{rules: list<ParityResolved>, answers: list<ParityAnswer>}
	 */
	private static function set( array $rules, array $urls ) {
		$resolved = array();
		$items    = array();
		foreach ( $rules as $position => $rule ) {
			$row        = self::row( $rule, $position );
			$item       = new Red_Item( (object) $row );
			$items[]    = $item;
			$resolved[] = array_merge(
				array(
					'id'     => $item->get_id(),
					'source' => $row['url'],
					'key'    => $row['match_url'],
					'target' => $row['action_data'],
					'status' => $row['action_code'],
				),
				self::resolved( $item )
			);
		}

		$answers = array();
		foreach ( $urls as $url ) {
			$answers[] = self::answer( $items, $url );
		}

		return array(
			'rules'   => $resolved,
			'answers' => $answers,
		);
	}

	/**
	 * A rule as Redirection's sanitizer would store it, as a database row.
	 *
	 * @param array $rule     Corpus rule.
	 * @param int   $position Position in its set.
	 * @phpstan-param ParityRule $rule
	 * @return ParityRow
	 */
	private static function row( array $rule, $position ) {
		$flags = new Red_Source_Flags( $rule['flags'] );
		$regex = $rule['flags']['flag_regex'];

		if ( $regex ) {
			$match_url = 'regex';
		} else {
			$matcher   = new Red_Url_Match( $rule['source'] );
			$match_url = $flags->is_query_exact_order() ? $matcher->get_url_with_params() : $matcher->get_url();
		}

		return array(
			'id'          => $rule['id'],
			'url'         => $rule['source'],
			'match_url'   => $match_url,
			'match_data'  => (string) wp_json_encode( array( 'source' => $rule['flags'] ) ),
			'regex'       => $regex ? 1 : 0,
			'action_type' => 'url',
			'action_code' => $rule['code'],
			'action_data' => $rule['target'],
			'match_type'  => 'url',
			'status'      => 'enabled',
			'position'    => $position,
			'group_id'    => 1,
		);
	}

	/**
	 * The flags Redirection resolved for a rule, in the plugin's wire format.
	 *
	 * @param Red_Item $item Rule.
	 * @return array{regex: bool, ignoreCase: bool, ignoreTrailing: bool, query: string}
	 */
	private static function resolved( Red_Item $item ) {
		$flags = $item->source_flags;
		if ( null === $flags ) {
			WP_CLI::error( "Redirection did not resolve the flags of rule {$item->get_id()}." );
		}

		return array(
			'regex'          => $flags->is_regex(),
			'ignoreCase'     => $flags->is_ignore_case(),
			'ignoreTrailing' => $flags->is_ignore_trailing(),
			'query'          => $flags->get_json()['flag_query'],
		);
	}

	/**
	 * Redirection's answer for one URL: the first rule that matches, as its front end picks it.
	 *
	 * @param array  $items Rules in the set.
	 * @param string $url   Requested URL.
	 * @phpstan-param list<Red_Item> $items
	 * @return ParityAnswer Rule ID, status code and sanitized location, or null for no redirect.
	 */
	private static function answer( array $items, $url ) {
		$request = new Red_Url_Request( $url );
		if ( ! $request->is_valid() ) {
			return null;
		}

		$match   = new Red_Url_Match( $request->get_decoded_url() );
		$keys    = array( $match->get_url(), $match->get_url_with_params(), 'regex' );
		$matched = array_values(
			array_filter(
				$items,
				static fn( Red_Item $item ): bool => in_array( $item->get_match_url(), $keys, true )
			)
		);
		usort( $matched, array( Red_Item::class, 'sort_urls' ) );

		foreach ( $matched as $item ) {
			$action = $item->get_match( $request->get_decoded_url(), $request->get_original_url() );
			if ( false !== $action ) {
				return array( $item->get_id(), $action->get_code(), wp_sanitize_redirect( (string) $action->get_target() ) );
			}
		}

		return null;
	}
}

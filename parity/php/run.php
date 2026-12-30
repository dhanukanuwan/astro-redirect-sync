<?php
/**
 * Parity harness, PHP side. Run inside WordPress with Redirection active:
 *
 *   wp eval-file wp-content/parity/php/run.php wp-content/parity/out/corpus.json
 *
 * For each rule set and URL in the corpus, answers as Redirection's front end
 * would, without its database: rows are built in memory, selected and sorted
 * as Red_Item::get_for_matched_url() selects them, and tried with
 * Red_Item::get_match(). Nothing is written and no hits are counted.
 *
 * Prints JSON between two marker lines, so the caller can ignore wp-env's own output.
 *
 * @package WPDoctor\AstroHeadlessBridge
 */

if ( ! class_exists( 'Red_Item' ) ) {
	fwrite( STDERR, "Redirection is not active.\n" );
	exit( 1 );
}

$corpus_file = $args[0] ?? '';
$corpus      = json_decode( (string) file_get_contents( $corpus_file ), true );
if ( ! is_array( $corpus ) ) {
	fwrite( STDERR, "Can't read the corpus at {$corpus_file}.\n" );
	exit( 1 );
}

// No hits, no logs, whatever else is hooked in.
remove_all_actions( 'redirection_visit' );
remove_all_actions( 'redirection_matched' );

/**
 * A rule as Redirection's sanitizer would store it, as a database row.
 *
 * @param array $rule     Corpus rule: id, source, target, code, flags.
 * @param int   $position Position in its set.
 * @return array
 */
function wpdoctor_parity_row( array $rule, $position ) {
	$flags = new Red_Source_Flags( $rule['flags'] );
	$regex = ! empty( $rule['flags']['flag_regex'] );

	if ( $regex ) {
		$match_url = 'regex';
	} else {
		$matcher   = new Red_Url_Match( $rule['source'] );
		$match_url = $flags->is_query_exact_order() ? $matcher->get_url_with_params() : $matcher->get_url();
	}

	return [
		'id'          => $rule['id'],
		'url'         => $rule['source'],
		'match_url'   => $match_url,
		'match_data'  => wp_json_encode( [ 'source' => $rule['flags'] ] ),
		'regex'       => $regex ? 1 : 0,
		'action_type' => 'url',
		'action_code' => $rule['code'],
		'action_data' => $rule['target'],
		'match_type'  => 'url',
		'status'      => 'enabled',
		'position'    => $position,
		'group_id'    => 1,
	];
}

/**
 * The flags Redirection resolved for a rule, in the plugin's wire format.
 *
 * @param Red_Item $item Rule.
 * @return array
 */
function wpdoctor_parity_resolved( Red_Item $item ) {
	$flags = ( new ReflectionProperty( Red_Item::class, 'source_flags' ) );
	$flags->setAccessible( true );
	/** @var Red_Source_Flags $source_flags */
	$source_flags = $flags->getValue( $item );

	return [
		'regex'          => $source_flags->is_regex(),
		'ignoreCase'     => $source_flags->is_ignore_case(),
		'ignoreTrailing' => $source_flags->is_ignore_trailing(),
		'query'          => $source_flags->get_json()['flag_query'],
	];
}

$results = [
	'redirection' => defined( 'REDIRECTION_VERSION' ) ? REDIRECTION_VERSION : 'unknown',
	'php'         => PHP_VERSION,
	'sets'        => [],
];

foreach ( $corpus['sets'] as $set ) {
	$rows  = [];
	$items = [];
	foreach ( $set['rules'] as $position => $rule ) {
		$row     = wpdoctor_parity_row( $rule, $position );
		$rows[]  = $row;
		$items[] = new Red_Item( (object) $row );
	}

	$rules = [];
	foreach ( $items as $i => $item ) {
		$rules[] = array_merge(
			[
				'id'     => $item->get_id(),
				'source' => $rows[ $i ]['url'],
				'key'    => $rows[ $i ]['match_url'],
				'target' => $rows[ $i ]['action_data'],
				'status' => $rows[ $i ]['action_code'],
			],
			wpdoctor_parity_resolved( $item )
		);
	}

	$answers = [];
	foreach ( $corpus['urls'] as $url ) {
		$request = new Red_Url_Request( $url );
		$answer  = null;

		if ( $request->is_valid() ) {
			$match   = new Red_Url_Match( $request->get_decoded_url() );
			$keys    = [ $match->get_url(), $match->get_url_with_params(), 'regex' ];
			$matched = array_values(
				array_filter(
					$items,
					function ( $item ) use ( $keys ) {
						return in_array( $item->get_match_url(), $keys, true );
					}
				)
			);
			usort( $matched, [ 'Red_Item', 'sort_urls' ] );

			foreach ( $matched as $item ) {
				$action = $item->get_match( $request->get_decoded_url(), $request->get_original_url() );
				if ( $action !== false ) {
					$location = wp_sanitize_redirect( (string) $action->get_target() );
					$answer   = [ $item->get_id(), $action->get_code(), $location ];
					break;
				}
			}
		}

		$answers[] = $answer;
	}

	$results['sets'][] = [
		'rules'   => $rules,
		'answers' => $answers,
	];
}

echo "---WPDOCTOR-PARITY-BEGIN---\n";
echo wp_json_encode( $results ), "\n";
echo "---WPDOCTOR-PARITY-END---\n";

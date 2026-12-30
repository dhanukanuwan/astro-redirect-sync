<?php
/**
 * Parity harness, PHP side. Prints Redirection's answer for each rule set and URL in the corpus.
 *
 * Run it with WP-CLI inside WordPress, with Redirection active:
 * `wp eval-file wp-content/parity/php/run.php wp-content/parity/out/corpus.json`
 *
 * The JSON is printed between two marker lines, so the caller can ignore wp-env's own output.
 *
 * @package WPDoctor\AstroHeadlessBridge
 */

defined( 'WP_CLI' ) || exit( 1 );

require_once __DIR__ . '/class-wpdoctor-parity-harness.php';

// WP-CLI's eval-file passes the arguments after the file name as $args.
WPDoctor_Parity_Harness::main( isset( $args ) && is_array( $args ) ? $args : array() );

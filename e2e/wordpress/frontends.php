<?php
/**
 * Plugin Name: WPDoctor e2e frontends
 * Description: For the e2e suite only. Sends WordPress's requests to *.localhost hosts to the machine that runs Docker, where the example sites listen.
 *
 * The plugin accepts plain http only for local frontend hosts, such as node.localhost. Inside the
 * wp-env containers such a host would be the container itself, so this gives cURL the address of
 * the machine instead: host.docker.internal where Docker provides it (Docker Desktop), else the
 * container's default gateway (Docker on Linux). Nothing else about the request changes: its URL,
 * Host header and signature stay as the plugin made them. `localhost` itself, WordPress's own
 * address in wp-env, is left alone.
 *
 * @package WPDoctor\AstroHeadlessBridge\E2E
 */

/**
 * The address of the machine that runs Docker, as the containers reach it.
 *
 * @return string|null Null when neither way finds one.
 */
function wpdoctor_e2e_docker_host(): ?string {
	$address = gethostbyname( 'host.docker.internal' );
	if ( 'host.docker.internal' !== $address ) {
		return $address;
	}

	// /proc/net/route: the default route has destination 00000000, and its gateway is the third
	// column, a little-endian hex IPv4 address.
	$routes = is_readable( '/proc/net/route' ) ? file( '/proc/net/route' ) : false;
	foreach ( false === $routes ? array() : $routes as $line ) {
		$columns = preg_split( '/\s+/', trim( $line ) );
		if ( false !== $columns && isset( $columns[2] ) && '00000000' === $columns[1] && 1 === preg_match( '/^[0-9A-Fa-f]{8}$/', $columns[2] ) ) {
			$packed = pack( 'V', (int) hexdec( $columns[2] ) );
			$ip     = inet_ntop( $packed );
			return false === $ip ? null : $ip;
		}
	}
	return null;
}

add_action(
	'http_api_curl',
	/**
	 * Points cURL at the machine that runs Docker for a *.localhost host.
	 *
	 * @param mixed $handle The cURL handle.
	 * @param mixed $args   The request's arguments.
	 * @param mixed $url    The request's URL.
	 */
	static function ( $handle, $args, $url ): void {
		$host = is_string( $url ) ? wp_parse_url( $url, PHP_URL_HOST ) : null;
		if ( ! $handle instanceof CurlHandle || ! is_string( $host ) || ! str_ends_with( strtolower( $host ), '.localhost' ) ) {
			return;
		}
		$address = wpdoctor_e2e_docker_host();
		if ( null === $address ) {
			return;
		}
		$port = wp_parse_url( $url, PHP_URL_PORT );
		$port = is_int( $port ) ? $port : ( 'https' === wp_parse_url( $url, PHP_URL_SCHEME ) ? 443 : 80 );
		curl_setopt( $handle, CURLOPT_RESOLVE, array( $host . ':' . $port . ':' . $address ) ); // phpcs:ignore WordPress.WP.AlternativeFunctions.curl_curl_setopt -- The http_api_curl action exists to set cURL options.
	},
	10,
	3
);

/**
 * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially useful
 * for Docker builds.
 */

/** @type {import("next").NextConfig} */
const nextConfig = {
	reactStrictMode: true,
	productionBrowserSourceMaps: false,
	poweredByHeader: false,
	compiler: {
		removeConsole:
			process.env.NODE_ENV === "production" ? { exclude: ["error"] } : false,
	},
	typescript: {
		ignoreBuildErrors: true,
	},
	experimental: {
		webpackMemoryOptimizations: true,
	},
	transpilePackages: ["@dokploy/server"],
	webpack(config, { dev, isServer }) {
		if (!dev && !isServer) {
			config.optimization = {
				...config.optimization,
				minimize: true,
			};
		}
		return config;
	},
	async headers() {
		return [
			{
				// Apply security headers to all routes
				source: "/:path*",
				headers: [
					{
						key: "X-Frame-Options",
						value: "DENY",
					},
					{
						key: "Content-Security-Policy",
						value: "frame-ancestors 'none'",
					},
					{
						key: "X-Content-Type-Options",
						value: "nosniff",
					},
					{
						key: "Referrer-Policy",
						value: "strict-origin-when-cross-origin",
					},
				],
			},
		];
	},
	async redirects() {
		return [
			{
				source: "/home/dashboard",
				destination: "/dashboard/home",
				permanent: false,
			},
			{
				source: "/home/dashboard/usage",
				destination: "/dashboard/usage",
				permanent: false,
			},
		];
	},
};

export default nextConfig;

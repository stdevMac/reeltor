import type { NextAuthConfig } from 'next-auth';

// Edge-safe: NO database adapter or Node-only crypto imports here. This config
// is consumed by middleware (Edge runtime) purely to verify JWT session cookies
// and re-used by the full Node.js instance in auth.ts.
//
// Providers (Credentials, optional Google OAuth, optional Email magic-link)
// are constructed dynamically per request in auth.ts from instance_settings +
// process.env. Never enable dangerous email account linking anywhere:
// Google OAuth linking is explicitly guarded in auth.ts so an unverified
// Credentials pre-registration cannot take over a victim's OAuth login.
export const authConfig = {
  // Self-hosted behind Caddy/nginx/Docker, so the request Host header is not
  // one Auth.js recognises by default. Host validation is enforced in
  // middleware.ts when AUTH_URL is pinned.
  trustHost: true,
  providers: [],
  pages: {
    signIn: '/sign-in',
    // Magic-link submit handoff. Path is locale-unaware (same as signIn);
    // next-intl middleware prefixes it with the visitor's locale.
    verifyRequest: '/sign-in/check-email',
    // Verification / AccessDenied / Configuration fall through to pages.error
    // (not pages.signIn). Route them to the branded form so expired magic
    // links never hit Auth.js's unstyled /api/auth/error page.
    error: '/sign-in',
  },
  callbacks: {
    jwt({ token, user }) {
      if (user) {
        if (user.id) token.sub = user.id;
        if (user.role) token.role = user.role;
        if (typeof user.sessionVersion === 'number') {
          token.sessionVersion = user.sessionVersion;
        }
      }
      return token;
    },
    // Expose the DB user id (token.sub), role, and sessionVersion on the
    // session so ensureUser() and admin checks can read them.
    session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      if (token.role === 'admin' || token.role === 'member') {
        session.user.role = token.role;
      }
      if (typeof token.sessionVersion === 'number') {
        session.user.sessionVersion = token.sessionVersion;
      }
      return session;
    },
  },
} satisfies NextAuthConfig;

export default authConfig;

import 'next-auth';

declare module 'next-auth' {
  interface User {
    role?: 'admin' | 'member';
    sessionVersion?: number;
  }

  interface Session {
    user: {
      id: string;
      role?: 'admin' | 'member';
      sessionVersion?: number;
    } & import('next-auth').DefaultSession['user'];
  }
}

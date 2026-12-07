import { NextResponse, type NextRequest } from 'next/server';
import { clearSessionCookies, isSecureRequest, TOKEN_COOKIE, WELCOME_COOKIE, welcomeCookieOptions } from './shared/server/auth/cookies';
import { isMockingEnabled } from './shared/server/auth/mocking';
import { isProtectedPath, isPublicPath, normalizePath, sanitizeReturnTo } from './shared/server/auth/routes';
import { validateToken } from './shared/server/auth/validateToken';

const HOME = '/home/';
const LOGIN = '/auth';
const OAUTH_CALLBACK = '/auth/callback/';

// No proxy do Next 16 o header Location precisa ser URL absoluta, mas `request.url` traz a origem interna do
// contêiner (ex.: http://localhost:3000). Por isso resolvemos a origem pública via cabeçalhos do proxy reverso.
function getPublicOrigin(request: NextRequest): string {
  const requestUrl = new URL(request.url);
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const protocol =
    forwardedProto === 'http' || forwardedProto === 'https' ? `${forwardedProto}:` : requestUrl.protocol;

  const rawHost = (request.headers.get('x-forwarded-host') ?? request.headers.get('host'))?.split(',')[0]?.trim();
  if (!rawHost || /[\u0000-\u001f\u007f\\/\s]/.test(rawHost)) return requestUrl.origin;

  try {
    const parsed = new URL(`${protocol}//${rawHost}`);
    if (parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) {
      return requestUrl.origin;
    }
    return parsed.origin;
  } catch {
    return requestUrl.origin;
  }
}

function createRedirect(request: NextRequest, destination: string) {
  return NextResponse.redirect(new URL(destination, getPublicOrigin(request)));
}

function createLoginRedirect(request: NextRequest, path: string, search: string, secure: boolean, clearSession: boolean) {
  const params = new URLSearchParams({ returnTo: `${path}${search}` });

  const response = createRedirect(request, `${LOGIN}?${params.toString()}`);
  if (clearSession) clearSessionCookies(response.cookies, secure);
  return response;
}

async function handlePublicPath(
  request: NextRequest,
  path: string,
  token: string | undefined,
  secure: boolean
): Promise<NextResponse> {
  const isLanding = path === '/' || path === '/landing';
  const isEntryPage = isLanding || path === LOGIN;
  if (!token || !isEntryPage) return NextResponse.next();

  const validation = await validateToken(token);
  if (validation.status === 'valid') {
    const destination = sanitizeReturnTo(request.nextUrl.searchParams.get('returnTo')) ?? HOME;
    const response = createRedirect(request, destination);
    if (isLanding) response.cookies.set(WELCOME_COOKIE, '1', welcomeCookieOptions(secure));
    return response;
  }
  if (validation.status === 'invalid') {
    const response = NextResponse.next();
    clearSessionCookies(response.cookies, secure);
    return response;
  }
  return NextResponse.next();
}

async function handleProtectedPath(
  request: NextRequest,
  path: string,
  search: string,
  token: string | undefined,
  secure: boolean
): Promise<NextResponse> {
  if (!token) return createLoginRedirect(request, path, search, secure, false);

  const validation = await validateToken(token);
  if (validation.status === 'invalid') return createLoginRedirect(request, path, search, secure, true);

  return NextResponse.next();
}

export async function proxy(request: NextRequest) {
  if (isMockingEnabled()) return NextResponse.next();

  const { pathname, search, searchParams } = request.nextUrl;
  const path = normalizePath(pathname);
  const secure = isSecureRequest(request.url, request.headers);
  const token = request.cookies.get(TOKEN_COOKIE)?.value;

  if (path === '/' && (searchParams.has('code') || searchParams.has('error'))) {
    return createRedirect(request, `${OAUTH_CALLBACK}${search}`);
  }

  if (isPublicPath(path)) {
    return handlePublicPath(request, path, token, secure);
  }

  // não é página: deixa o Next responder com o 404, sem mandar quem não está logado para o login
  if (!isProtectedPath(path)) return NextResponse.next();

  return handleProtectedPath(request, path, search, token, secure);
}

export const config = {
  // Não exclui caminhos com ponto: a URL do produto leva o nome dele ('MSG 2.0'). Um arquivo de `public/` fora das
  // pastas abaixo passa pelo proxy, mas como não é página ele só o deixa seguir.
  matcher: ['/((?!_next|bff|images|locales|favicon\\.ico|mockServiceWorker\\.js).*)']
};

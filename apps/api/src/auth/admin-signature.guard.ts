import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';

type RawRequest = Request & { rawBody?: Buffer };

/**
 * The support console, calling the API.
 *
 * **A third secret, and deliberately not one of the two that exist.** BP §9.5:
 * distinct trust domains use distinct keys. `INTERNAL_BILLING_SECRET` mints
 * entitlements and starts checkouts; the notice secret sends email. This one
 * suspends accounts. A compromise of any of the three must not confer the
 * others, and `apps/web` — which holds the first — is a separate deployable
 * from `apps/admin`, which holds this.
 *
 * **The API cannot verify an admin cookie**, and does not try. That cookie is
 * signed with `ADMIN_JWT_SECRET` and pinned to `aud: dossier-admin`, both of
 * which live in another process by design. The admin app resolves the acting
 * admin from its own verified session and names them in the body this HMAC
 * covers — the same shape `POST /v1/billing/checkout` already uses for
 * `accountId`, and the reason `ADMIN_API_SECRET` is guarded like a credential:
 * it is one.
 *
 * Fails closed when unset, and compares in constant time. The HMAC covers the
 * raw bytes rather than a re-serialisation, because two JSON encoders order
 * keys differently and a signature over a re-serialisation fails intermittently
 * (CP §4 A08).
 *
 * This is why every admin route is a POST, including the reads: a GET has no
 * body to sign, and a second signing scheme over a URL is how one of the two
 * ends up weaker. The console has no cacheable read anyway.
 */
@Injectable()
export class AdminSignatureGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const secret = process.env.ADMIN_API_SECRET;
    if (secret === undefined || secret.length === 0) {
      throw new UnauthorizedException('Admin calls are not configured');
    }

    const request = context.switchToHttp().getRequest<RawRequest>();
    const provided = request.headers['x-dossier-admin-signature'];
    if (typeof provided !== 'string') throw new UnauthorizedException('Unsigned');

    const raw = request.rawBody ?? Buffer.from('');
    const expected = createHmac('sha256', secret).update(raw).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Unsigned');
    }
    return true;
  }
}

import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';

type RawRequest = Request & { rawBody?: Buffer };

/**
 * The web app, calling the API on a signed-in user's behalf.
 *
 * `apps/web` holds the account session; `apps/api` holds device credentials.
 * Linking a fleet to an account and starting a checkout both need the account,
 * which only the web knows, so the web signs the hop — the mirror image of
 * `HttpBudgetNotifier`, which already signs api → web with the same scheme.
 *
 * **A distinct secret, not the notifier's** (BP §13). These endpoints decide who
 * is entitled and who gets charged; a compromise of the notice-sending secret
 * must not also mint entitlements.
 *
 * Fails closed when unset, and compares in constant time. The HMAC covers the
 * raw bytes rather than a re-serialisation, because two JSON encoders order keys
 * differently and a signature over a re-serialisation fails intermittently
 * (CP §4 A08).
 */
@Injectable()
export class InternalSignatureGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const secret = process.env.INTERNAL_BILLING_SECRET;
    if (secret === undefined || secret.length === 0) {
      throw new UnauthorizedException('Internal billing calls are not configured');
    }

    const request = context.switchToHttp().getRequest<RawRequest>();
    const provided = request.headers['x-dossier-signature'];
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

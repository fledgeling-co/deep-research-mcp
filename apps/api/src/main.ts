// Dev boot runs through @swc-node/register — the SAME transform as the prod build
// (nest build -b swc) — so SWC-only boot crashes (circular-import TDZ) reproduce
// locally (BP §15). Don't switch dev to ts-node/tsc.
import 'reflect-metadata';
import helmet from 'helmet';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  // `rawBody: true` keeps the untouched bytes on the request. Both webhook
  // verifiers HMAC or JWS-verify the exact payload that was signed, and a body
  // that has been through a JSON parse and back is a different string (CP §4 A08).
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.use(helmet());
  // Global validation (CP §2): whitelist strips undeclared fields so an attacker
  // can't slip extras into a DTO; forbidNonWhitelisted turns a stripped field
  // into a 400 rather than a silent drop (the `.strict()` equivalent, so a
  // client sending `fleetId` learns it is not a field the caller gets to set);
  // transform materialises typed instances.
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  const openapi = new DocumentBuilder()
    .setTitle('Dossier API')
    .setVersion('0.1.0')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, openapi));
  app.enableShutdownHooks();
  // Overridable so a second checkout (a parallel branch, a reviewer's worktree)
  // can run alongside the first instead of failing on EADDRINUSE.
  const port = Number(process.env.PORT ?? 3101);
  await app.listen(port);
  console.log(`api listening on :${port} (http://api.dossier.local — OpenAPI at /docs)`);
}
void bootstrap();

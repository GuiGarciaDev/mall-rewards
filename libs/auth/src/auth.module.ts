import { type DynamicModule, Module, type ModuleMetadata } from '@nestjs/common';
import { JwtAuthGuard, RolesGuard } from './guards';
import { JwtVerifier, type JwtVerifierOptions } from './jwt-verifier';

export interface AuthModuleOptions {
  imports?: ModuleMetadata['imports'];
  inject?: (string | symbol | (abstract new (...args: never[]) => unknown))[];
  useFactory: (...dependencies: never[]) => JwtVerifierOptions;
}

@Module({})
export class AuthModule {
  static register(options: AuthModuleOptions): DynamicModule {
    return {
      module: AuthModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: JwtVerifier,
          useFactory: (...dependencies: never[]) =>
            new JwtVerifier(options.useFactory(...dependencies)),
          inject: options.inject ?? [],
        },
        JwtAuthGuard,
        RolesGuard,
      ],
      exports: [JwtVerifier, JwtAuthGuard, RolesGuard],
    };
  }
}

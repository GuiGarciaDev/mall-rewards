import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { ROLES, type Role } from '../../domain/role';

export class RegisterCustomerRequest {
  @ApiProperty({ example: 'Ana Silva', maxLength: 120 })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'ana@example.com', maxLength: 254 })
  @IsString()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ example: '529.982.247-25', description: 'With or without the mask.' })
  @IsString()
  @MaxLength(14)
  cpf!: string;

  @ApiProperty({
    example: 'correct-horse-1',
    description: '8 to 128 characters, with at least one letter and one digit.',
  })
  @IsString()
  @MaxLength(256)
  password!: string;
}

export class RegisterCustomerResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;
}

export class LoginRequest {
  @ApiProperty({ example: 'ana@example.com' })
  @IsString()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ example: 'correct-horse-1' })
  @IsString()
  @MaxLength(256)
  password!: string;
}

export class RefreshTokenRequest {
  @ApiProperty()
  @IsString()
  @MaxLength(256)
  refreshToken!: string;
}

export class TokenResponse {
  @ApiProperty({ description: 'RS256 JWT, valid for 15 minutes.' })
  accessToken!: string;

  @ApiProperty({ description: 'Single-use token, valid for 7 days.' })
  refreshToken!: string;

  @ApiProperty({ example: 'Bearer' })
  tokenType!: 'Bearer';

  @ApiProperty({ description: 'Seconds until the access token expires.', example: 900 })
  expiresIn!: number;

  @ApiProperty({ description: 'Seconds until the refresh token expires.', example: 604800 })
  refreshExpiresIn!: number;
}

export class MeResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty({ type: String, nullable: true, example: '529.982.247-25' })
  cpf!: string | null;

  @ApiProperty({ enum: ROLES })
  role!: Role;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class SessionResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'date-time', description: 'When the user signed in.' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', description: 'Last login or refresh of the session.' })
  lastUsedAt!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  })
  userAgent!: string | null;

  @ApiProperty({ description: 'Whether the access token of this request belongs to the session.' })
  current!: boolean;
}

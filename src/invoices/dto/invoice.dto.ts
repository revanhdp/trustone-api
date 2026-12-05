import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const toBoolean = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

export const INVOICE_STATUSES = ['draft', 'issued', 'paid', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const PAYMENT_METHODS = ['bank_transfer', 'cash', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const MAX_INVOICE_ITEMS = 100;
/** Upper bound for any single money input (Rp 100 billion). */
const MAX_AMOUNT = 100_000_000_000;
const MONEY = { maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false } as const;

export class InvoiceItemDto {
  @IsOptional()
  @IsUUID()
  productId?: string;

  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Nama item wajib diisi' })
  @MaxLength(300)
  productName: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  sku?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  variantName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30)
  unit?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity: number;

  @Type(() => Number)
  @IsNumber(MONEY)
  @Min(0)
  @Max(MAX_AMOUNT)
  unitPrice: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(MONEY)
  @Min(0)
  @Max(MAX_AMOUNT)
  discountAmount?: number;
}

/** Full replacement of a draft invoice (the editor always sends the whole form). */
export class UpdateInvoiceDto {
  @Transform(trim)
  @IsString()
  @MinLength(2, { message: 'Nama / perusahaan minimal 2 karakter' })
  @MaxLength(300)
  customerName: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(160)
  companyName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^\+?[0-9][0-9\s\-().]{6,24}$/, { message: 'Nomor WhatsApp tidak valid' })
  whatsappNumber?: string;

  @IsOptional()
  @Transform(trim)
  @IsEmail({}, { message: 'Format email tidak valid' })
  @MaxLength(200)
  email?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  billingAddress?: string;

  @IsOptional()
  @IsDateString({ strict: true }, { message: 'Tanggal invoice tidak valid' })
  issueDate?: string;

  @IsOptional()
  @IsDateString({ strict: true }, { message: 'Tanggal jatuh tempo tidak valid' })
  dueDate?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(4000)
  notes?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(4000)
  paymentInstructions?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(4000)
  internalNote?: string;

  @Type(() => Number)
  @IsNumber(MONEY)
  @Min(0)
  @Max(MAX_AMOUNT)
  discountTotal: number;

  @Type(() => Number)
  @IsNumber(MONEY)
  @Min(0)
  @Max(100)
  taxRate: number;

  @Type(() => Number)
  @IsNumber(MONEY)
  @Min(0)
  @Max(MAX_AMOUNT)
  shippingCost: number;

  @IsArray()
  @ArrayMinSize(1, { message: 'Invoice minimal berisi satu item' })
  @ArrayMaxSize(MAX_INVOICE_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => InvoiceItemDto)
  items: InvoiceItemDto[];
}

export class MarkPaidDto {
  @IsDateString({ strict: true }, { message: 'Tanggal pembayaran tidak valid' })
  paidAt: string;

  @IsIn(PAYMENT_METHODS)
  paymentMethod: PaymentMethod;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  paymentReference?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  paymentNote?: string;
}

export class VoidInvoiceDto {
  @Transform(trim)
  @IsString()
  @MinLength(3, { message: 'Alasan pembatalan minimal 3 karakter' })
  @MaxLength(1000)
  reason: string;
}

export class AdminInvoiceQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(INVOICE_STATUSES)
  status?: InvoiceStatus;

  /** Only issued invoices whose due date has passed. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  overdue?: boolean;

  @IsOptional()
  @IsUUID()
  inquiryId?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

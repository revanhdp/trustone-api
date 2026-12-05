import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AdminController } from '../auth/admin-controller.decorator.js';
import { CurrentAdmin } from '../auth/current-admin.decorator.js';
import type { SessionUser } from '../auth/sessions.repository.js';
import { AdminInvoiceQueryDto, MarkPaidDto, UpdateInvoiceDto, VoidInvoiceDto } from './dto/invoice.dto.js';
import { InvoicesService } from './invoices.service.js';

@ApiTags('public: invoices')
@Controller('invoices/public')
export class InvoicesPublicController {
  constructor(private readonly invoices: InvoicesService) {}

  /** Customer view of an issued invoice, by its unguessable link token. 30 requests / minute / IP. */
  @Get(':token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async get(@Param('token') token: string) {
    return { data: await this.invoices.getPublic(token) };
  }
}

@AdminController('invoices', 'invoices')
export class InvoicesAdminController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  list(@Query() query: AdminInvoiceQueryDto) {
    return this.invoices.listAdmin(query);
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.invoices.getAdmin(id) };
  }

  /** Replaces a draft invoice; totals are recalculated server-side. */
  @Put(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateInvoiceDto, @CurrentAdmin() admin: SessionUser) {
    return { data: await this.invoices.update(id, dto, admin) };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: SessionUser) {
    await this.invoices.removeDraft(id, admin);
  }

  /** Returns `{ invoice, publicToken }`; the raw token is not retrievable later. */
  @Post(':id/issue')
  @HttpCode(200)
  async issue(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: SessionUser) {
    return { data: await this.invoices.issue(id, admin) };
  }

  @Post(':id/regenerate-link')
  @HttpCode(200)
  async regenerateLink(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: SessionUser) {
    return { data: await this.invoices.regenerateLink(id, admin) };
  }

  @Post(':id/mark-paid')
  @HttpCode(200)
  async markPaid(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MarkPaidDto, @CurrentAdmin() admin: SessionUser) {
    return { data: await this.invoices.markPaid(id, dto, admin) };
  }

  @Post(':id/void')
  @HttpCode(200)
  async voidInvoice(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidInvoiceDto, @CurrentAdmin() admin: SessionUser) {
    return { data: await this.invoices.voidInvoice(id, dto, admin) };
  }
}

/** `POST /admin/inquiries/:id/invoices`: creates a draft invoice from the inquiry. */
@AdminController('inquiries', 'invoices')
export class InquiryInvoicesAdminController {
  constructor(private readonly invoices: InvoicesService) {}

  @Post(':id/invoices')
  @HttpCode(201)
  async create(@Param('id', ParseUUIDPipe) inquiryId: string, @CurrentAdmin() admin: SessionUser) {
    return { data: await this.invoices.createFromInquiry(inquiryId, admin) };
  }
}

import { Module } from '@nestjs/common';
import { InquiryInvoicesAdminController, InvoicesAdminController, InvoicesPublicController } from './invoices.controller.js';
import { InvoicesRepository } from './invoices.repository.js';
import { InvoicesService } from './invoices.service.js';

@Module({
  controllers: [InvoicesPublicController, InvoicesAdminController, InquiryInvoicesAdminController],
  providers: [InvoicesRepository, InvoicesService],
})
export class InvoicesModule {}

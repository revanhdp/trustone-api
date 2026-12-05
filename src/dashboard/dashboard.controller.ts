import { Get, Query } from '@nestjs/common';
import { AdminController } from '../auth/admin-controller.decorator.js';
import { DashboardService } from './dashboard.service.js';
import { DashboardQueryDto } from './dto/dashboard.dto.js';

@AdminController('dashboard', 'dashboard')
export class DashboardAdminController {
  constructor(private readonly dashboard: DashboardService) {}

  /** Sales (inquiries closed, paid invoices) and interest (inquiries received) for a period in Asia/Jakarta. */
  @Get('sales-interest')
  async salesInterest(@Query() query: DashboardQueryDto) {
    return { data: await this.dashboard.salesAndInterest(query.range) };
  }
}

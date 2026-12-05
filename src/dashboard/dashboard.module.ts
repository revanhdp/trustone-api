import { Module } from '@nestjs/common';
import { DashboardAdminController } from './dashboard.controller.js';
import { DashboardRepository } from './dashboard.repository.js';
import { DashboardService } from './dashboard.service.js';

@Module({
  controllers: [DashboardAdminController],
  providers: [DashboardRepository, DashboardService],
})
export class DashboardModule {}

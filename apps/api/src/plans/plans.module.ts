import { Global, Module } from '@nestjs/common';
import { PlanService } from './plan.service';
import { PlansController } from './plans.controller';

@Global()
@Module({ controllers: [PlansController], providers: [PlanService], exports: [PlanService] })
export class PlansModule {}

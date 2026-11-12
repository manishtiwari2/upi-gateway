import { Module } from '@nestjs/common';
import { InvitesController } from './invites.controller';
import { TeamController } from './team.controller';
import { TeamService } from './team.service';

@Module({
  controllers: [TeamController, InvitesController],
  providers: [TeamService],
  exports: [TeamService],
})
export class TeamModule {}

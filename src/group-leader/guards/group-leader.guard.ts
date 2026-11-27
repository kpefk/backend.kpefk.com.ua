import {
	CanActivate,
	ExecutionContext,
	ForbiddenException,
	Injectable
} from '@nestjs/common'
import { UserRole } from '@prisma/client'
import type { Request } from 'express'

import { GroupAccessService } from '../group-access.service'

/**
 * Пропускає до групи з :groupId лише тих, кому вона доступна на «Моїй групі»:
 * куратора, завідувача відділення (групи закріплених спеціальностей),
 * заступника директора / директора / адміністратора.
 *
 * Must be applied AFTER AuthGuard (requires request.user).
 */
@Injectable()
export class GroupLeaderGuard implements CanActivate {
	public constructor(private readonly access: GroupAccessService) {}

	public async canActivate(context: ExecutionContext): Promise<boolean> {
		const req = context
			.switchToHttp()
			.getRequest<Request & { user: { id: string; role: UserRole } }>()
		const user = req.user

		const groupId = Array.isArray(req.params['groupId'])
			? req.params['groupId'][0]
			: req.params['groupId']
		if (!groupId)
			throw new ForbiddenException('groupId відсутній у маршруті.')

		const allowed = await this.access.canAccessGroup(
			user.id,
			user.role,
			groupId
		)
		if (!allowed) {
			throw new ForbiddenException(
				user.role === UserRole.HEAD_OF_DEPARTMENT
					? 'Ця група не належить до закріплених за вами спеціальностей.'
					: 'Ви не є керівником цієї групи.'
			)
		}

		return true
	}
}

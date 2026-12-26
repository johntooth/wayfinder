import {
  CreateGroup,
  UpdateGroup,
  DeleteGroup,
  ListGroups,
  ListManageableGroups,
  ListGroupMembers,
  AddGroupMember,
  SetGroupMemberRole,
  RemoveGroupMember,
  ResolveGroupAuthorization,
} from "@wayfinder/application";
import type { IGroupRepository } from "@wayfinder/domain";

// Groups and delegated sharing (ADR-036), kept out of container.ts so that file
// stays under the size limit.
export const buildGroupUseCases = (groups: IGroupRepository) => ({
  createGroup: new CreateGroup(groups),
  updateGroup: new UpdateGroup(groups),
  deleteGroup: new DeleteGroup(groups),
  listGroups: new ListGroups(groups),
  listManageableGroups: new ListManageableGroups(groups),
  listGroupMembers: new ListGroupMembers(groups),
  addGroupMember: new AddGroupMember(groups),
  setGroupMemberRole: new SetGroupMemberRole(groups),
  removeGroupMember: new RemoveGroupMember(groups),
  resolveGroupAuthorization: new ResolveGroupAuthorization(groups),
});

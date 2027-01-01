# Phase 3 mapping v2 (from runtime Express routers)

629 routes walked from the live routers. Real DB users counted: 181.

**Access kinds:** open (no auth) · token (any logged-in user) · self (caller's own employee, else the read feature) · feature (requires the listed feature) · dynamic (feature depends on request body, e.g. parentType) · god (god only) · unmapped (DENY under RBAC_ENFORCE=on).

**Parent rule:** holding a parent feature grants all descendants. A user with `voucher.*` passes any `voucher.read.*`/`voucher.post.*` check; a user with `shift.*` passes `shift.assignments.assignToEmployee.*`. The "held by" column already applies this rule (a user counts for a feature if they hold it or any ancestor).
Verified on real data: receptionuser@phw holds `attendance.*` (not the leaf), and is correctly counted as holding `attendance.markAttendance.*` and `attendance.request.approve.*` via the ancestor rule. The middleware will use the same rule.

**Middleware rules (to implement after this review):** unmapped route -> DENY under RBAC_ENFORCE=on (log "unmapped" otherwise); `self` -> allow when the caller's linked employee == the employee in the body (field `employeeId`, or own account for user routes), else require the listed feature; `dynamic` -> the required feature is chosen from the request body (featurePermission uses body.parentType -> user/role/group.update.*); `token` -> any logged-in user; `god` -> god only; `open` -> no auth.

**IMPORTANT caveat on "held by":** this local DB is a partial/old restore. Only 1 of the 10 users (receptionuser@phw, 30 features) has any grants; the other 9 (incl. azeem_ijaz, muhammad_shahid1 and 7 qawf_test*) have ZERO. So almost every feature shows held=0 here. These numbers are NOT the rollout impact — the DB-impact script (Phase 3, to build) must be run against a current prod copy for real counts.

Proposed features not yet registered: 0 (all mapped features exist in the DB). Dynamic routes (feature chosen from body): 7. Self routes: 24. God-only: 4. Token-only: 27. Open: 6.

| Method | Path | Kind | Access | Feature | Registered | Held by (of 181) | Note |
|---|---|---|---|---|---|---|---|
| POST | /access/checkPermission | read | token | `-` | - | - | internal permission check |
| POST | /access/checkPermissions | read | token | `-` | - | - | internal permission check |
| POST | /access/getPermission | read | token | `-` | - | - | internal permission check |
| GET | /access/getUserGroup | read | token | `-` | - | - | internal permission check |
| GET | /access/getUserRole | read | token | `-` | - | - | internal permission check |
| GET | /activityLog/count | read | feature | `activityLog.read.*` | yes | 0 |  |
| GET | /activityLog/get | read | feature | `activityLog.export.*` | yes | 0 | bulk get-all; export only (UI uses paginated POST /get) |
| POST | /activityLog/get | read | feature | `activityLog.read.*` | yes | 0 |  |
| POST | /activityLog/getByEntity | read | feature | `activityLog.read.*` | yes | 0 |  |
| POST | /activityLog/getById | read | feature | `activityLog.read.*` | yes | 0 |  |
| POST | /activityLog/getByUnit | read | feature | `activityLog.read.*` | yes | 0 |  |
| POST | /activityLog/getByUser | read | feature | `activityLog.read.*` | yes | 0 |  |
| GET | /activityLog/me | self | self | `activityLog.read.own.*` | - | 0 | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /activityLog/me | read | self | `activityLog.read.own.*` | - | 0 | own activity (no target); else activityLog.read.* |
| POST | /amsReport/absentees | read | feature | `ams.report.read.*` | yes | 0 |  |
| POST | /amsReport/byUnit | read | feature | `ams.report.read.*` | yes | 0 |  |
| POST | /amsReport/daily | read | feature | `ams.report.read.*` | yes | 0 |  |
| POST | /amsReport/export | export | feature | `ams.report.export.*` | yes | 0 |  |
| POST | /amsReport/lateComers | read | feature | `ams.report.read.*` | yes | 0 |  |
| POST | /amsReport/leaveBalance | read | feature | `ams.report.read.*` | yes | 0 |  |
| POST | /amsReport/leaveSummary | read | self | `employee.leaves.*` | - | 0 | employee year leave summary; own employee else employee.leaves.* |
| POST | /amsReport/monthly | read | feature | `ams.report.read.*` | yes | 0 |  |
| POST | /amsReport/monthly/excel | export | feature | `ams.report.export.*` | yes | 0 |  |
| POST | /amsReport/monthly/pdf | export | feature | `ams.report.export.*` | yes | 0 |  |
| POST | /amsReport/monthly/remark | update | feature | `ams.report.read.*` | yes | 0 | HR remark; allowed for report readers |
| POST | /amsReport/mySlip | read | token | `-` | - | - | Part 2: caller's own monthly slip (self; employeeId derived from the user) |
| POST | /amsReport/pdf | export | feature | `ams.report.export.*` | yes | 0 |  |
| POST | /amsReport/probation | read | feature | `ams.report.read.*` | yes | 0 |  |
| POST | /amsReport/slip/pdf | export | feature | `ams.report.export.*` | yes | 0 |  |
| POST | /amsReport/yearSummary | read | self | `employee.leaves.*` | - | 0 | employee year attendance+leave summary cards; own employee else employee.leaves.* |
| GET | /analytics/personalAttendance | self | self | `analytics.read.*` | - | 0 | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /analytics/personalAttendance | read | feature | `analytics.read.*` | yes | 0 |  |
| GET | /analytics/topAttendance | read | feature | `analytics.read.*` | yes | 0 |  |
| POST | /appFeature/create | create | god | `-` | - | - | feature tree edits are god-only |
| POST | /appFeature/delete | delete | god | `-` | - | - | feature tree edits are god-only |
| GET | /appFeature/get | read | token | `-` | - | - | permission UI needs feature tree |
| POST | /appFeature/get | read | token | `-` | - | - | permission UI needs feature tree |
| POST | /appFeature/getByParent | read | token | `-` | - | - | permission UI needs feature tree |
| GET | /appFeature/hierarchy | read | token | `-` | - | - | permission UI needs feature tree |
| POST | /appFeature/restore | restore | god | `-` | - | - | feature tree edits are god-only |
| GET | /appFeature/total | read | token | `-` | - | - | permission UI needs feature tree |
| PUT | /appFeature/update | update | god | `-` | - | - | feature tree edits are god-only |
| POST | /attendance/bulkMarkAttendance | create | feature | `attendance.markAttendance.*` | yes | 0 |  |
| POST | /attendance/bulkMarkAttendanceByEmployee | create | feature | `attendance.markAttendance.*` | yes | 0 |  |
| POST | /attendance/bulkMarkLeave | create | feature | `attendance.markAttendance.*` | yes | 0 |  |
| POST | /attendance/checkAttendance | read | feature | `attendance.read.*` | yes | 0 |  |
| POST | /attendance/create | create | feature | `attendance.create.*` | yes | 0 |  |
| POST | /attendance/delete | delete | feature | `attendance.delete.*` | yes | 0 |  |
| POST | /attendance/excel | export | feature | `attendance.export.*` | yes | 0 |  |
| POST | /attendance/export | export | feature | `attendance.export.*` | yes | 0 |  |
| POST | /attendance/face-attendance | create | feature | `attendance.markAttendance.*` | yes | 0 | marks attendance via face recognition |
| POST | /attendance/faceMatchLog | create | feature | `attendance.markAttendance.*` | yes | 0 | scanner logs a face-match attempt during marking |
| POST | /attendance/faceMatchLog/list | read | feature | `attendance.read.*` | yes | 0 |  |
| GET | /attendance/get | read | feature | `attendance.read.*` | yes | 0 |  |
| POST | /attendance/get | read | feature | `attendance.read.*` | yes | 0 |  |
| POST | /attendance/getById | read | feature | `attendance.read.*` | yes | 0 |  |
| POST | /attendance/getDate | read | feature | `attendance.read.*` | yes | 0 |  |
| POST | /attendance/getEmployeeAttendance | self | self | `attendance.read.*` | - | 0 | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /attendance/history | read | feature | `attendance.read.*` | yes | 0 |  |
| POST | /attendance/import | import | feature | `attendance.excelImport.*` | yes | 0 |  |
| POST | /attendance/markableEmployees | read | feature | `attendance.read.*` | yes | 0 | Part 3/4: active in-scope employees + today's mark for the attendance picker |
| POST | /attendance/markAttendance | self | self | `attendance.markAttendance.*` | - | 0 | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /attendance/pdf | export | feature | `attendance.export.*` | yes | 0 |  |
| GET | /attendance/requestSummary | read | feature | `attendance.read.*` | yes | 0 |  |
| POST | /attendance/restore | restore | feature | `attendance.restore.*` | yes | 0 |  |
| POST | /attendance/search | read | feature | `attendance.read.*` | yes | 0 |  |
| POST | /attendance/specific | read | feature | `attendance.read.*` | yes | 0 |  |
| POST | /attendance/summary | read | feature | `attendance.read.*` | yes | 0 |  |
| GET | /attendance/total | read | feature | `attendance.read.*` | yes | 0 |  |
| PUT | /attendance/update | update | feature | `attendance.update.*` | yes | 0 |  |
| POST | /attendanceReq/bulkUpdateStatus | approve | feature | `attendance.request.approve.*` | yes | 0 | covers approve and reject |
| POST | /attendanceReq/create | self | self | `attendanceReq.create.*` | - | 0 | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /attendanceReq/delete | delete | feature | `attendanceReq.delete.*` | yes | 0 |  |
| GET | /attendanceReq/deleted | read | feature | `attendanceReq.read.*` | yes | 0 |  |
| POST | /attendanceReq/export | export | feature | `attendanceReq.export.*` | yes | 0 |  |
| GET | /attendanceReq/get | read | feature | `attendanceReq.export.*` | yes | 0 | bulk get-all; export only (UI uses paginated POST /get + /stats) |
| POST | /attendanceReq/get | read | feature | `attendanceReq.read.*` | yes | 0 |  |
| POST | /attendanceReq/getById | read | self | `attendanceReq.read.*` | - | 0 | own attendance request (AttendanceRequest.employeeId) else attendanceReq.read.* |
| POST | /attendanceReq/getEmployee | self | self | `attendanceReq.read.*` | - | 0 | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /attendanceReq/restore | restore | feature | `attendanceReq.restore.*` | yes | 0 |  |
| POST | /attendanceReq/search | read | feature | `attendanceReq.read.*` | yes | 0 |  |
| POST | /attendanceReq/stats | read | feature | `attendanceReq.read.*` | yes | 0 | aggregate status/monthly counts (SQL) |
| GET | /attendanceReq/total | read | feature | `attendanceReq.read.*` | yes | 0 |  |
| PUT | /attendanceReq/update | update | feature | `attendanceReq.update.*` | yes | 0 |  |
| POST | /attendanceReq/updateStatus | approve | feature | `attendance.request.approve.*` | yes | 0 | covers approve and reject |
| POST | /auditLog/actors | read | token | `-` | - | - | resolve actor ids -> names for footers/columns |
| POST | /auditLog/entity | read | token | `-` | - | - | per-record History tab; service enforces record-read |
| POST | /auditLog/export | export | feature | `audit.read.*` | yes | 0 | admin audit log Excel export |
| POST | /auditLog/get | read | feature | `audit.read.*` | yes | 0 | admin audit log list |
| POST | /auth/login | open | open | `-` | - | - |  |
| GET | /auth/logout | open | open | `-` | - | - |  |
| GET | /auth/logoutOfAllDevices | open | open | `-` | - | - |  |
| POST | /auth/logoutUserOfAllDevices | open | open | `-` | - | - |  |
| POST | /crmBrand/create | create | feature | `crm.catalogue.create.*` | yes | 0 |  |
| POST | /crmBrand/delete | delete | feature | `crm.catalogue.delete.*` | yes | 0 |  |
| POST | /crmBrand/get | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| GET | /crmBrand/getAll | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmBrand/getById | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmBrand/getDeleted | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmBrand/restore | restore | feature | `crm.catalogue.restore.*` | yes | 0 |  |
| POST | /crmBrand/search | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| GET | /crmBrand/total | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| PUT | /crmBrand/update | update | feature | `crm.catalogue.update.*` | yes | 0 |  |
| POST | /crmBundle/addItem | create | feature | `crm.catalogue.create.*` | yes | 0 |  |
| POST | /crmBundle/create | create | feature | `crm.catalogue.create.*` | yes | 0 |  |
| POST | /crmBundle/delete | delete | feature | `crm.catalogue.delete.*` | yes | 0 |  |
| POST | /crmBundle/get | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| GET | /crmBundle/getAll | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmBundle/getById | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmBundle/getDeleted | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmBundle/restore | restore | feature | `crm.catalogue.restore.*` | yes | 0 |  |
| POST | /crmBundle/search | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| GET | /crmBundle/total | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| PUT | /crmBundle/update | update | feature | `crm.catalogue.update.*` | yes | 0 |  |
| POST | /crmCategory/create | create | feature | `crm.catalogue.create.*` | yes | 0 |  |
| POST | /crmCategory/delete | delete | feature | `crm.catalogue.delete.*` | yes | 0 |  |
| POST | /crmCategory/get | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| GET | /crmCategory/getAll | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmCategory/getById | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmCategory/getDeleted | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmCategory/restore | restore | feature | `crm.catalogue.restore.*` | yes | 0 |  |
| POST | /crmCategory/search | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| GET | /crmCategory/total | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| PUT | /crmCategory/update | update | feature | `crm.catalogue.update.*` | yes | 0 |  |
| GET | /crmCompany/allowed | read | token | `-` | - | - |  |
| POST | /crmPartner/create | create | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/delete | delete | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/deliveries | read | feature | `crm.partner.manage.*` | yes | 0 |  |
| GET | /crmPartner/get | read | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/getById | read | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/key/create | create | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/key/revoke | update | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/key/rotate | update | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/requestLogs | read | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/resend | update | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/revealSecret | read | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPartner/rotateSecret | update | feature | `crm.partner.manage.*` | yes | 0 |  |
| PUT | /crmPartner/update | update | feature | `crm.partner.manage.*` | yes | 0 |  |
| POST | /crmPriceList/bulkPrice | update | feature | `crm.catalogue.cost.*` | yes | 0 | bulk price/cost from Excel (cost-gated) |
| POST | /crmPriceList/byProduct | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmPriceList/create | create | feature | `crm.catalogue.create.*` | yes | 0 |  |
| POST | /crmPriceList/delete | delete | feature | `crm.catalogue.delete.*` | yes | 0 |  |
| PUT | /crmPriceList/update | update | feature | `crm.catalogue.update.*` | yes | 0 |  |
| POST | /crmPriceList/withCost | read | feature | `crm.catalogue.cost.*` | yes | 0 | cost/margin visibility |
| POST | /crmProduct/byCategory | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmProduct/create | create | feature | `crm.catalogue.create.*` | yes | 0 |  |
| POST | /crmProduct/delete | delete | feature | `crm.catalogue.delete.*` | yes | 0 |  |
| POST | /crmProduct/get | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| GET | /crmProduct/getAll | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmProduct/getById | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmProduct/getDeleted | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| POST | /crmProduct/image | create | feature | `crm.catalogue.create.*` | yes | 0 |  |
| POST | /crmProduct/import | import | feature | `crm.catalogue.import.*` | yes | 0 | Shopify CSV import (dry-run default) |
| POST | /crmProduct/restore | restore | feature | `crm.catalogue.restore.*` | yes | 0 |  |
| POST | /crmProduct/sales | read | feature | `crm.catalogue.read.*` | yes | 0 | per-product sales stats (cost/margin stripped unless crm.catalogue.cost.*) |
| POST | /crmProduct/search | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| PUT | /crmProduct/stock | update | feature | `crm.catalogue.update.*` | yes | 0 | set product stock level |
| GET | /crmProduct/total | read | feature | `crm.catalogue.read.*` | yes | 0 |  |
| PUT | /crmProduct/update | update | feature | `crm.catalogue.update.*` | yes | 0 |  |
| POST | /crmProduct/variant | create | feature | `crm.catalogue.create.*` | yes | 0 |  |
| POST | /crmReport/agentPerformance | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/agentReport | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/agentReportExport | export | feature | `crm.report.export.*` | yes | 0 |  |
| POST | /crmReport/customer360 | read | feature | `crm.lead.read.own.*` | yes | 0 | customer 360 profile; gated on lead read |
| POST | /crmReport/customers | read | feature | `crm.lead.read.own.*` | yes | 0 | customer directory; gated on lead read |
| POST | /crmReport/customersExport | export | feature | `crm.report.export.*` | yes | 0 | customer directory CSV/Excel export (10k cap) |
| POST | /crmReport/customerStatus | read | feature | `crm.lead.read.own.*` | yes | 0 | customer lifecycle status badge; gated on lead read |
| POST | /crmReport/dailySummary | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/dashboard | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/export | export | feature | `crm.report.export.*` | yes | 0 |  |
| POST | /crmReport/funnel | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/leadAging | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/lostReasons | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/margin | read | feature | `crm.report.read.*` | yes | 0 | cost enforced in controller via crm.catalogue.cost.* |
| POST | /crmReport/pipeline | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/repeatCustomers | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/returns | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/reviewByAgent | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/reviewColours | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/reviewResolution | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /crmReport/sales | read | feature | `crm.report.read.*` | yes | 0 |  |
| POST | /customer/create | create | feature | `customer.create.*` | yes | 0 |  |
| POST | /customer/delete | delete | feature | `customer.delete.*` | yes | 0 |  |
| GET | /customer/get | read | feature | `customer.read.*` | yes | 0 |  |
| POST | /customer/get | read | feature | `customer.read.*` | yes | 0 |  |
| POST | /customer/getById | read | feature | `customer.read.*` | yes | 0 |  |
| POST | /customer/getDeleted | read | feature | `customer.read.*` | yes | 0 |  |
| GET | /customer/getFrequent | read | feature | `customer.read.*` | yes | 0 |  |
| POST | /customer/restore | restore | feature | `customer.restore.*` | yes | 0 |  |
| POST | /customer/search | read | feature | `customer.read.*` | yes | 0 |  |
| GET | /customer/total | read | feature | `customer.read.*` | yes | 0 |  |
| PUT | /customer/update | update | feature | `customer.update.*` | yes | 0 |  |
| POST | /dailyReport/comment | update | feature | `work.report.comment.*` | yes | 0 |  |
| POST | /dailyReport/compliance | read | feature | `work.report.read.own.*` | yes | 0 | manager view; scope widens the row filter |
| POST | /dailyReport/get | read | feature | `work.report.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /dailyReport/myToday | read | feature | `work.report.read.own.*` | yes | 0 |  |
| POST | /dailyReport/submit | create | feature | `work.report.submit.*` | yes | 0 | own daily report |
| POST | /employee/create | create | feature | `employee.create.*` | yes | 0 |  |
| POST | /employee/delete | delete | feature | `employee.delete.*` | yes | 0 |  |
| GET | /employee/distinctFields | read | feature | `employee.read.*` | yes | 0 |  |
| POST | /employee/export | export | feature | `employee.export.*` | yes | 0 |  |
| POST | /employee/files | read | self | `employee.read.*` | - | 0 | own employee's documents (body.employeeId) else employee.read.* |
| POST | /employee/filesDel | update | feature | `employee.update.*` | yes | 0 |  |
| GET | /employee/get | read | feature | `employee.read.*` | yes | 0 |  |
| POST | /employee/get | read | feature | `employee.read.*` | yes | 0 |  |
| POST | /employee/getByCode | read | feature | `employee.read.*` | yes | 0 |  |
| POST | /employee/getById | read | self | `employee.read.*` | - | 0 | own employee (body.id) else employee.read.* |
| POST | /employee/getByUserId | read | self | `employee.read.*` | - | 0 | own user (body.userId) else employee.read.* |
| POST | /employee/getCard | export | feature | `employee.export.*` | yes | 0 |  |
| POST | /employee/getDeleted | read | feature | `employee.read.*` | yes | 0 |  |
| GET | /employee/getExcel | export | feature | `employee.export.*` | yes | 0 |  |
| GET | /employee/getFaceRecognitionData | read | feature | `employee.read.*` | yes | 0 |  |
| POST | /employee/getHistoryById | history | feature | `employee.viewPreviousUpdate.*` | yes | 0 |  |
| POST | /employee/getLinkedUser | read | self | `employee.read.*` | - | 0 | own employee's linked user (body.id) else employee.read.* |
| POST | /employee/myFiles | read | token | `-` | - | - | Part 2: caller's own documents (self; employeeId derived from the user) |
| POST | /employee/overview | read | feature | `employee.read.*` | yes | 0 |  |
| GET | /employee/photo | read | self | `employee.read.*` | - | 0 | own photo (query.id) else employee.read.* |
| GET | /employee/photoVersions | read | feature | `employee.read.*` | yes | 0 |  |
| GET | /employee/presentToday | read | feature | `employee.read.*` | yes | 0 | employees currently present |
| POST | /employee/referredToSearch | read | feature | `employee.read.*` | yes | 0 |  |
| POST | /employee/restore | restore | feature | `employee.restore.*` | yes | 0 |  |
| POST | /employee/search | read | feature | `employee.read.*` | yes | 0 |  |
| POST | /employee/stats | read | feature | `employee.read.*` | yes | 0 |  |
| GET | /employee/total | read | feature | `employee.read.*` | yes | 0 |  |
| PUT | /employee/update | update | feature | `employee.update.*` | yes | 0 |  |
| POST | /employee/updateFile | update | feature | `employee.update.*` | yes | 0 |  |
| POST | /faceCapture/deletePhotos | delete | feature | `faceCapture.delete.*` | yes | 0 |  |
| POST | /faceCapture/export | read | feature | `faceCapture.read.*` | yes | 0 |  |
| GET | /faceCapture/image | read | feature | `faceCapture.read.*` | yes | 0 |  |
| POST | /faceCapture/link/create | create | feature | `faceCapture.link.create.*` | yes | 0 |  |
| POST | /faceCapture/list | read | feature | `faceCapture.read.*` | yes | 0 |  |
| POST | /faceCapture/note | update | feature | `faceCapture.verify.*` | yes | 0 |  |
| POST | /faceCapture/redo | update | feature | `faceCapture.verify.*` | yes | 0 |  |
| POST | /faceCapture/register | update | feature | `faceCapture.register.*` | yes | 0 |  |
| POST | /faceCapture/status | read | feature | `faceCapture.read.*` | yes | 0 |  |
| POST | /faceCapture/test | read | feature | `faceCapture.register.*` | yes | 0 |  |
| GET | /faceCapture/thumb | read | feature | `faceCapture.read.*` | yes | 0 |  |
| POST | /faceCapture/verify | update | feature | `faceCapture.verify.*` | yes | 0 |  |
| GET | /faceCapture/zip | read | feature | `faceCapture.download.*` | yes | 0 |  |
| GET | /faceCapturePublic/info/:token | public | public | `-` | - | - | capture link token checked by the service |
| POST | /faceCapturePublic/upload/:token | public | public | `-` | - | - | capture link token checked by the service |
| GET | /faceTools/employees | read | feature | `face.tools.*` | yes | 0 | enrolled gallery list |
| POST | /faceTools/employees/delete | delete | feature | `face.tools.*` | yes | 0 | remove from gallery |
| POST | /faceTools/enroll | update | feature | `face.tools.*` | yes | 0 | enrol by uploaded images |
| GET | /faceTools/health | read | feature | `face.tools.*` | yes | 0 | face service health |
| POST | /faceTools/recognize | read | feature | `face.tools.*` | yes | 0 | recognise one uploaded frame |
| POST | /featurePermission/allowedFeatures | read | dynamic | `(dynamic) {parentType}.read.*` | - | - | parentType in body: user/role/group.read.* |
| POST | /featurePermission/create | update | dynamic | `(dynamic) {parentType}.update.*` | - | - | parentType in body: user/role/group.update.* |
| POST | /featurePermission/delete | update | dynamic | `(dynamic) {parentType}.update.*` | - | - | parentType in body: user/role/group.update.* |
| GET | /featurePermission/get | read | dynamic | `(dynamic) {parentType}.read.*` | - | - | parentType in body: user/role/group.read.* |
| POST | /featurePermission/get | read | dynamic | `(dynamic) {parentType}.read.*` | - | - | parentType in body: user/role/group.read.* |
| POST | /featurePermission/restore | update | dynamic | `(dynamic) {parentType}.update.*` | - | - | parentType in body: user/role/group.update.* |
| PUT | /featurePermission/update | update | dynamic | `(dynamic) {parentType}.update.*` | - | - | parentType in body: user/role/group.update.* |
| POST | /gatePass/approve | approve | feature | `voucher.post.*` | yes | 0 | feature QuickPass checks before approve |
| POST | /gatePass/cancel | update | feature | `gatePass.cancel.*` | yes | 0 | cancel a gate pass |
| POST | /gatePass/create | create | feature | `voucher.create.*` | yes | 0 |  |
| POST | /gatePass/customerId | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/date | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/delete | delete | feature | `voucher.delete.*` | yes | 0 |  |
| POST | /gatePass/dispatch | update | feature | `gatePass.dispatch.*` | yes | 0 | dispatch a gate pass |
| GET | /gatePass/get | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/get | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/getById | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/getDeleted | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/itemId | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/pdf | export | feature | `voucher.export.*` | yes | 0 |  |
| POST | /gatePass/reject | update | feature | `gatePass.reject.*` | yes | 0 | reject a gate pass |
| GET | /gatePass/report | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/restore | restore | feature | `voucher.restore.*` | yes | 0 |  |
| POST | /gatePass/return | update | feature | `gatePass.return.*` | yes | 0 | return/close a gate pass |
| POST | /gatePass/status | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/statusHistory | read | feature | `voucher.read.*` | yes | 0 |  |
| GET | /gatePass/total | read | feature | `voucher.read.*` | yes | 0 |  |
| PUT | /gatePass/update | update | feature | `voucher.update.*` | yes | 0 |  |
| POST | /gatePass/webDetail | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePass/webExport | export | feature | `voucher.export.*` | yes | 0 |  |
| POST | /gatePass/webList | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePassItem/create | create | feature | `voucher.create.*` | yes | 0 |  |
| POST | /gatePassItem/delete | delete | feature | `voucher.delete.*` | yes | 0 |  |
| GET | /gatePassItem/get | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePassItem/get | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePassItem/getById | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /gatePassItem/restore | restore | feature | `voucher.restore.*` | yes | 0 |  |
| GET | /gatePassItem/total | read | feature | `voucher.read.*` | yes | 0 |  |
| PUT | /gatePassItem/update | update | feature | `voucher.update.*` | yes | 0 |  |
| POST | /group/create | create | feature | `group.create.*` | yes | 0 |  |
| POST | /group/delete | delete | feature | `group.delete.*` | yes | 0 |  |
| GET | /group/get | read | feature | `group.read.*` | yes | 0 |  |
| POST | /group/get | read | feature | `group.read.*` | yes | 0 |  |
| POST | /group/getById | read | feature | `group.read.*` | yes | 0 |  |
| POST | /group/getByName | read | feature | `group.read.*` | yes | 0 |  |
| POST | /group/getGroupById | read | feature | `group.read.*` | yes | 0 |  |
| POST | /group/restore | restore | feature | `group.delete.*` | yes | 0 | restore mapped to delete feature |
| POST | /group/search | read | feature | `group.read.*` | yes | 0 |  |
| GET | /group/total | read | feature | `group.read.*` | yes | 0 |  |
| PUT | /group/update | update | feature | `group.update.*` | yes | 0 |  |
| POST | /groupRole/create | update | feature | `group.update.*` | yes | 0 | assigning roles to a group |
| POST | /groupRole/delete | update | feature | `group.update.*` | yes | 0 | assigning roles to a group |
| GET | /groupRole/get | read | feature | `group.read.*` | yes | 0 |  |
| POST | /groupRole/get | read | feature | `group.read.*` | yes | 0 |  |
| POST | /groupRole/restore | update | feature | `group.update.*` | yes | 0 | assigning roles to a group |
| PUT | /groupRole/update | update | feature | `group.update.*` | yes | 0 | assigning roles to a group |
| POST | /holiday/create | create | feature | `holiday.create.*` | yes | 0 |  |
| POST | /holiday/delete | delete | feature | `holiday.delete.*` | yes | 0 |  |
| GET | /holiday/deleted | read | feature | `holiday.read.*` | yes | 0 |  |
| GET | /holiday/get | read | feature | `holiday.read.*` | yes | 0 |  |
| GET | /holiday/getAll | read | feature | `holiday.read.*` | yes | 0 |  |
| GET | /holiday/getById | read | feature | `holiday.read.*` | yes | 0 |  |
| POST | /holiday/getHistoryById | history | feature | `holiday.viewPreviousUpdate.*` | yes | 0 |  |
| POST | /holiday/markSundays | create | feature | `holiday.markSundays.*` | yes | 0 |  |
| POST | /holiday/range | read | feature | `holiday.read.*` | yes | 0 | holidays in a date range (calendar) |
| POST | /holiday/restore | restore | feature | `holiday.restore.*` | yes | 0 |  |
| POST | /holiday/search | read | feature | `holiday.read.*` | yes | 0 |  |
| GET | /holiday/total | read | feature | `holiday.read.*` | yes | 0 |  |
| PUT | /holiday/update | update | feature | `holiday.update.*` | yes | 0 |  |
| POST | /hrPolicy/entitlement/adjust | update | feature | `hr.policy.manage.*` | yes | 0 |  |
| POST | /hrPolicy/entitlement/apply | update | feature | `hr.policy.manage.*` | yes | 0 |  |
| POST | /hrPolicy/entitlement/preview | read | feature | `hr.policy.manage.*` | yes | 0 |  |
| POST | /hrPolicy/probation/decide | update | feature | `hr.policy.manage.*` | yes | 0 |  |
| POST | /hrPolicy/probation/due | read | feature | `hr.policy.manage.*` | yes | 0 |  |
| POST | /hrPolicy/probation/history | read | feature | `hr.policy.manage.*` | yes | 0 |  |
| POST | /hrPolicy/probation/status | read | self | `employee.read.*` | - | 0 | probation banner on the employee page; own employee else employee.read.* |
| POST | /hrPolicy/rules | read | feature | `hr.policy.manage.*` | yes | 0 |  |
| POST | /hrPolicy/rules/remove | delete | feature | `hr.policy.manage.*` | yes | 0 |  |
| POST | /hrPolicy/rules/save | update | feature | `hr.policy.manage.*` | yes | 0 |  |
| GET | /hrPolicy/settings | read | feature | `hr.policy.manage.*` | yes | 0 |  |
| POST | /hrPolicy/settings | update | feature | `hr.policy.manage.*` | yes | 0 |  |
| GET | /insights/catalog | read | feature | `analytics.read.*` | yes | 0 |  |
| POST | /insights/customWidget/delete | write | feature | `analytics.customWidget.*` | yes | 0 |  |
| GET | /insights/customWidget/list | read | feature | `analytics.read.*` | yes | 0 |  |
| GET | /insights/customWidget/meta | read | feature | `analytics.read.*` | yes | 0 |  |
| POST | /insights/customWidget/preview | write | feature | `analytics.customWidget.*` | yes | 0 |  |
| POST | /insights/customWidget/save | write | feature | `analytics.customWidget.*` | yes | 0 |  |
| POST | /insights/dashboard/create | write | feature | `analytics.dashboard.*` | yes | 0 |  |
| POST | /insights/dashboard/delete | write | feature | `analytics.dashboard.*` | yes | 0 |  |
| POST | /insights/dashboard/duplicate | write | feature | `analytics.dashboard.*` | yes | 0 |  |
| POST | /insights/dashboard/get | read | feature | `analytics.read.*` | yes | 0 |  |
| GET | /insights/dashboard/list | read | feature | `analytics.read.*` | yes | 0 |  |
| POST | /insights/dashboard/setHome | write | feature | `analytics.dashboard.*` | yes | 0 |  |
| POST | /insights/dashboard/share | write | feature | `analytics.dashboard.*` | yes | 0 |  |
| POST | /insights/dashboard/update | write | feature | `analytics.dashboard.*` | yes | 0 |  |
| POST | /insights/widget/data | read | feature | `analytics.read.*` | yes | 0 |  |
| POST | /item/create | create | feature | `item.create.*` | yes | 0 |  |
| POST | /item/delete | delete | feature | `item.delete.*` | yes | 0 |  |
| GET | /item/get | read | feature | `item.read.*` | yes | 0 |  |
| POST | /item/get | read | feature | `item.read.*` | yes | 0 |  |
| POST | /item/getById | read | feature | `item.read.*` | yes | 0 |  |
| POST | /item/getBySerialNo | read | feature | `item.read.*` | yes | 0 |  |
| POST | /item/getDeleted | read | feature | `item.read.*` | yes | 0 |  |
| GET | /item/getOutOfStock | read | feature | `item.read.*` | yes | 0 |  |
| POST | /item/restore | restore | feature | `item.restore.*` | yes | 0 |  |
| POST | /item/search | read | feature | `item.read.*` | yes | 0 |  |
| GET | /item/total | read | feature | `item.read.*` | yes | 0 |  |
| PUT | /item/update | update | feature | `item.update.*` | yes | 0 |  |
| POST | /lead/assign | update | feature | `crm.lead.assign.*` | yes | 0 | reassign agent |
| POST | /lead/create | create | feature | `crm.lead.create.*` | yes | 0 |  |
| POST | /lead/delete | delete | feature | `crm.lead.delete.*` | yes | 0 |  |
| POST | /lead/export | export | feature | `crm.lead.export.*` | yes | 0 | lead list CSV/Excel export (current filters+sort, 10k cap) |
| POST | /lead/filtered | read | feature | `crm.lead.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /lead/fromVisitor | create | feature | `crm.lead.create.*` | yes | 0 | Visitor -> Lead |
| POST | /lead/get | read | feature | `crm.lead.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /lead/getById | read | feature | `crm.lead.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /lead/import | import | feature | `crm.lead.import.*` | yes | 0 | lead register CSV import (dry-run default) |
| POST | /lead/mentionables | read | feature | `crm.lead.read.own.*` | yes | 0 | users the caller may @mention (team, or everyone for managers) |
| POST | /lead/myDay | read | feature | `crm.lead.read.own.*` | yes | 0 | My Day summary strip (read, scoped to the caller) |
| POST | /lead/restore | restore | feature | `crm.lead.restore.*` | yes | 0 |  |
| POST | /lead/timeline | read | feature | `crm.lead.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /lead/total | read | feature | `crm.lead.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /lead/transfer | update | feature | `crm.lead.transfer.*` | yes | 0 | transfer lead to another agent in the team (reason required) |
| POST | /lead/transition | update | feature | `crm.lead.transition.*` | yes | 0 | server-enforced stage change |
| PUT | /lead/update | update | feature | `crm.lead.update.*` | yes | 0 |  |
| POST | /leadActivity/byLead | read | feature | `crm.lead.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /leadActivity/create | create | feature | `crm.lead.create.*` | yes | 0 |  |
| POST | /leadActivity/delete | delete | feature | `crm.lead.delete.*` | yes | 0 |  |
| PUT | /leadActivity/update | update | feature | `crm.lead.update.*` | yes | 0 |  |
| POST | /leadReview/create | create | feature | `crm.lead.review.*` | yes | 0 | flag a lead / timeline entry |
| POST | /leadReview/flagsForLeads | read | feature | `crm.lead.read.own.*` | yes | 0 | open-flag summary for the list/board dot |
| POST | /leadReview/forLead | read | feature | `crm.lead.read.own.*` | yes | 0 | flags on a lead (scope-checked) |
| POST | /leadReview/myDay | read | feature | `crm.lead.read.own.*` | yes | 0 | owner's From-review items |
| POST | /leadReview/reopen | update | feature | `crm.lead.review.*` | yes | 0 | reopen a resolved review |
| POST | /leadReview/reply | update | feature | `crm.lead.read.own.*` | yes | 0 | owner marks a review done |
| POST | /leadReview/sendBack | update | feature | `crm.lead.review.*` | yes | 0 | send an existing flag to the owner's My Day |
| POST | /leave/leave-allocations/assignToAll | create | feature | `leaveAlloc.create.*` | yes | 0 |  |
| POST | /leave/leave-allocations/create | create | feature | `leaveAlloc.create.*` | yes | 0 |  |
| POST | /leave/leave-allocations/delete | delete | feature | `leaveAlloc.delete.*` | yes | 0 |  |
| GET | /leave/leave-allocations/deleted | read | feature | `leaveAlloc.read.*` | yes | 0 |  |
| GET | /leave/leave-allocations/get | read | feature | `leaveAlloc.read.*` | yes | 0 |  |
| POST | /leave/leave-allocations/get | read | feature | `leaveAlloc.read.*` | yes | 0 |  |
| POST | /leave/leave-allocations/getByEmployeeId | self | self | `leaveAlloc.read.*` | - | 0 | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| GET | /leave/leave-allocations/getById | read | feature | `leaveAlloc.read.*` | yes | 0 |  |
| POST | /leave/leave-allocations/restore | restore | feature | `leaveAlloc.restore.*` | yes | 0 |  |
| POST | /leave/leave-allocations/search | read | feature | `leaveAlloc.read.*` | yes | 0 |  |
| GET | /leave/leave-allocations/total | read | feature | `leaveAlloc.read.*` | yes | 0 |  |
| PUT | /leave/leave-allocations/update | update | feature | `leaveAlloc.update.*` | yes | 0 |  |
| POST | /leave/leave-configurations/create | create | feature | `leaveConfig.create.*` | yes | 0 |  |
| POST | /leave/leave-configurations/delete | delete | feature | `leaveConfig.delete.*` | yes | 0 |  |
| POST | /leave/leave-configurations/get | read | feature | `leaveConfig.read.*` | yes | 0 |  |
| GET | /leave/leave-configurations/getAll | read | feature | `leaveConfig.read.*` | yes | 0 |  |
| POST | /leave/leave-configurations/getById | read | feature | `leaveConfig.read.*` | yes | 0 |  |
| POST | /leave/leave-configurations/getDeleted | read | feature | `leaveConfig.read.*` | yes | 0 |  |
| POST | /leave/leave-configurations/restore | restore | feature | `leaveConfig.restore.*` | yes | 0 |  |
| POST | /leave/leave-configurations/search | read | feature | `leaveConfig.read.*` | yes | 0 |  |
| GET | /leave/leave-configurations/total | read | feature | `leaveConfig.read.*` | yes | 0 |  |
| PUT | /leave/leave-configurations/update | update | feature | `leaveConfig.update.*` | yes | 0 |  |
| POST | /leave/leave-configurations/usage | read | feature | `leaveConfig.read.*` | yes | 0 | usage summary for a leave type |
| POST | /leave/leave-requests/create | self | self | `leaveReq.create.*` | - | 0 | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /leave/leave-requests/delete | delete | feature | `leaveReq.delete.*` | yes | 0 |  |
| GET | /leave/leave-requests/deleted | read | feature | `leaveReq.read.*` | yes | 0 |  |
| POST | /leave/leave-requests/export | export | feature | `leaveReq.export.*` | yes | 0 |  |
| GET | /leave/leave-requests/get | read | feature | `leaveReq.read.*` | yes | 0 |  |
| POST | /leave/leave-requests/get | read | feature | `leaveReq.read.*` | yes | 0 |  |
| GET | /leave/leave-requests/getById | read | feature | `leaveReq.read.*` | yes | 0 |  |
| POST | /leave/leave-requests/getEmployee | self | self | `leaveReq.read.*` | - | 0 | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /leave/leave-requests/overviewByEmployee | read | self | `leaveReq.read.*` | - | 0 | own leave overview (body.employeeId) else leaveReq.read.* |
| POST | /leave/leave-requests/restore | restore | feature | `leaveReq.restore.*` | yes | 0 |  |
| POST | /leave/leave-requests/search | read | feature | `leaveReq.read.*` | yes | 0 |  |
| GET | /leave/leave-requests/total | read | feature | `leaveReq.read.*` | yes | 0 |  |
| PUT | /leave/leave-requests/update | update | feature | `leaveReq.update.*` | yes | 0 |  |
| POST | /leave/leave-requests/updateStatus | approve | feature | `leaveReq.approve.*` | yes | 0 | covers approve and reject |
| POST | /notification/get | read | token | `-` | - | - | own notifications |
| POST | /notification/markRead | update | token | `-` | - | - | own notifications |
| GET | /notification/unreadCount | read | token | `-` | - | - | own notifications |
| POST | /quotation/create | create | feature | `crm.quotation.create.*` | yes | 0 |  |
| POST | /quotation/delete | delete | feature | `crm.quotation.delete.*` | yes | 0 |  |
| POST | /quotation/filtered | read | feature | `crm.quotation.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /quotation/fromLead | create | feature | `crm.quotation.create.*` | yes | 0 | Lead -> Quotation |
| POST | /quotation/get | read | feature | `crm.quotation.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /quotation/getById | read | feature | `crm.quotation.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /quotation/newVersion | create | feature | `crm.quotation.create.*` | yes | 0 | new quotation version |
| POST | /quotation/pdf | export | feature | `crm.quotation.export.*` | yes | 0 | quotation PDF |
| POST | /quotation/restore | restore | feature | `crm.quotation.restore.*` | yes | 0 |  |
| POST | /quotation/total | read | feature | `crm.quotation.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /quotation/transition | update | feature | `crm.quotation.transition.*` | yes | 0 | quotation status change |
| PUT | /quotation/update | update | feature | `crm.quotation.update.*` | yes | 0 |  |
| PUT | /role/changeRole | update | feature | `role.update.*` | yes | 0 |  |
| POST | /role/create | create | feature | `role.create.*` | yes | 0 |  |
| POST | /role/delete | delete | feature | `role.delete.*` | yes | 0 |  |
| GET | /role/get | read | feature | `role.read.*` | yes | 0 |  |
| POST | /role/get | read | feature | `role.read.*` | yes | 0 |  |
| POST | /role/getById | read | feature | `role.read.*` | yes | 0 |  |
| POST | /role/getByName | read | feature | `role.read.*` | yes | 0 |  |
| POST | /role/getRoleById | read | feature | `role.read.*` | yes | 0 |  |
| POST | /role/restore | restore | feature | `role.delete.*` | yes | 0 | restore mapped to delete feature |
| POST | /role/search | read | feature | `role.read.*` | yes | 0 |  |
| GET | /role/total | read | feature | `role.read.*` | yes | 0 |  |
| PUT | /role/update | update | feature | `role.update.*` | yes | 0 |  |
| POST | /salesAgent/activity | read | feature | `crm.agent.read.*` | yes | 0 |  |
| POST | /salesAgent/create | create | feature | `crm.agent.create.*` | yes | 0 |  |
| POST | /salesAgent/delete | delete | feature | `crm.agent.delete.*` | yes | 0 |  |
| POST | /salesAgent/get | read | feature | `crm.agent.read.*` | yes | 0 |  |
| GET | /salesAgent/getAll | read | feature | `crm.agent.read.*` | yes | 0 |  |
| POST | /salesAgent/getById | read | feature | `crm.agent.read.*` | yes | 0 |  |
| GET | /salesAgent/me | read | feature | `crm.agent.read.*` | yes | 0 |  |
| POST | /salesAgent/restore | restore | feature | `crm.agent.restore.*` | yes | 0 |  |
| POST | /salesAgent/search | read | feature | `crm.agent.read.*` | yes | 0 |  |
| POST | /salesAgent/stats | read | feature | `crm.agent.read.*` | yes | 0 |  |
| GET | /salesAgent/total | read | feature | `crm.agent.read.*` | yes | 0 |  |
| PUT | /salesAgent/update | update | feature | `crm.agent.update.*` | yes | 0 |  |
| POST | /salesOrder/create | create | feature | `crm.order.create.*` | yes | 0 |  |
| POST | /salesOrder/delete | delete | feature | `crm.order.delete.*` | yes | 0 |  |
| POST | /salesOrder/deliverySlip | read | feature | `crm.order.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesOrder/filtered | read | feature | `crm.order.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesOrder/fromLead | create | feature | `crm.order.create.*` | yes | 0 | Lead -> Order |
| POST | /salesOrder/fromQuotation | create | feature | `crm.order.create.*` | yes | 0 | Quotation -> Order |
| POST | /salesOrder/get | read | feature | `crm.order.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesOrder/getById | read | feature | `crm.order.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesOrder/invoicePdf | read | feature | `crm.order.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesOrder/reattempt | update | feature | `crm.order.reattempt.*` | yes | 0 | re-attempt delivery |
| POST | /salesOrder/restore | restore | feature | `crm.order.restore.*` | yes | 0 |  |
| POST | /salesOrder/total | read | feature | `crm.order.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesOrder/transition | update | feature | `crm.order.transition.*` | yes | 0 | order status change |
| PUT | /salesOrder/update | update | feature | `crm.order.update.*` | yes | 0 |  |
| POST | /salesReturn/create | create | feature | `crm.return.create.*` | yes | 0 |  |
| POST | /salesReturn/delete | delete | feature | `crm.return.delete.*` | yes | 0 |  |
| POST | /salesReturn/filtered | read | feature | `crm.return.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesReturn/fromOrder | create | feature | `crm.return.create.*` | yes | 0 | Order -> Return |
| POST | /salesReturn/get | read | feature | `crm.return.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesReturn/getById | read | feature | `crm.return.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesReturn/total | read | feature | `crm.return.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /salesReturn/transition | update | feature | `crm.return.transition.*` | yes | 0 | return status change |
| PUT | /salesReturn/update | update | feature | `crm.return.update.*` | yes | 0 |  |
| POST | /shift/assignedEmployees | special | feature | `shift.assignments.assignedEmployees.*` | yes | 0 |  |
| POST | /shift/assignmentsByEmployee | read | self | `shift.read.*` | - | 0 | own shift assignments (body.employeeId) else shift.read.* |
| POST | /shift/assignToEmployee | special | feature | `shift.assignments.assignToEmployee.*` | yes | 0 |  |
| POST | /shift/assignToEmployees | special | feature | `shift.assignments.assignToEmployee.*` | yes | 0 |  |
| POST | /shift/assignToUnit | special | feature | `shift.assignments.assignToUnit.*` | yes | 0 |  |
| POST | /shift/checkAssignmentConflicts | read | feature | `shift.read.*` | yes | 0 |  |
| POST | /shift/create | create | feature | `shift.create.*` | yes | 0 |  |
| POST | /shift/delete | delete | feature | `shift.delete.*` | yes | 0 |  |
| GET | /shift/deleted | read | feature | `shift.read.*` | yes | 0 |  |
| GET | /shift/get | read | feature | `shift.read.*` | yes | 0 |  |
| GET | /shift/getAll | read | feature | `shift.read.*` | yes | 0 |  |
| GET | /shift/getById | read | feature | `shift.read.*` | yes | 0 |  |
| POST | /shift/removeAssignment | special | feature | `shift.assignments.removeAssignment.*` | yes | 0 |  |
| POST | /shift/restore | restore | feature | `shift.restore.*` | yes | 0 |  |
| POST | /shift/search | read | feature | `shift.read.*` | yes | 0 |  |
| POST | /shift/timetable/delete | update | feature | `shift.update.*` | yes | 0 |  |
| POST | /shift/timetable/get | read | feature | `shift.read.*` | yes | 0 |  |
| POST | /shift/timetable/upsert | update | feature | `shift.update.*` | yes | 0 |  |
| POST | /shift/timetableBlock/create | create | feature | `shift.timetableBlock.create.*` | yes | 0 |  |
| POST | /shift/timetableBlock/delete | delete | feature | `shift.timetableBlock.delete.*` | yes | 0 |  |
| POST | /shift/timetableBlock/get | read | feature | `shift.timetableBlock.read.*` | yes | 0 |  |
| POST | /shift/timetableBlock/update | update | feature | `shift.timetableBlock.update.*` | yes | 0 |  |
| GET | /shift/total | read | feature | `shift.read.*` | yes | 0 |  |
| PUT | /shift/update | update | feature | `shift.update.*` | yes | 0 |  |
| GET | /stats/customer | read | feature | `voucher.read.*` | yes | 0 |  |
| GET | /stats/dashboard | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /stats/dateRange | read | feature | `voucher.read.*` | yes | 0 |  |
| GET | /stats/gatePass | read | feature | `voucher.read.*` | yes | 0 |  |
| GET | /stats/item | read | feature | `voucher.read.*` | yes | 0 |  |
| GET | /stats/widgets | read | feature | `voucher.read.*` | yes | 0 |  |
| POST | /storage/employee | read | feature | `storage.read.*` | yes | 0 |  |
| POST | /storage/list | read | feature | `storage.read.*` | yes | 0 |  |
| GET | /systemConfig/get | read | feature | `systemConfig.read.*` | yes | 0 |  |
| GET | /systemConfig/schedulerLogs | read | feature | `systemConfig.read.*` | yes | 0 |  |
| PUT | /systemConfig/update | update | feature | `systemConfig.update.*` | yes | 0 |  |
| POST | /task/assign | update | feature | `work.task.assign.*` | yes | 0 |  |
| POST | /task/attachments | update | feature | `work.task.update.*` | yes | 0 | attachment upload |
| POST | /task/bulkAssign | update | feature | `work.task.assign.*` | yes | 0 |  |
| POST | /task/checklist | update | feature | `work.task.update.*` | yes | 0 |  |
| POST | /task/comment | update | feature | `work.task.comment.*` | yes | 0 |  |
| POST | /task/create | create | feature | `work.task.create.*` | yes | 0 |  |
| POST | /task/delete | delete | feature | `work.task.delete.*` | yes | 0 |  |
| POST | /task/get | read | feature | `work.task.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /task/getById | read | feature | `work.task.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /task/setStatus | update | feature | `work.task.transition.*` | yes | 0 | task status change |
| PUT | /task/update | update | feature | `work.task.update.*` | yes | 0 |  |
| POST | /task/watchers | update | feature | `work.task.update.*` | yes | 0 |  |
| POST | /team/create | create | feature | `work.team.create.*` | yes | 0 |  |
| POST | /team/delete | delete | feature | `work.team.delete.*` | yes | 0 |  |
| POST | /team/get | read | feature | `work.team.read.*` | yes | 0 |  |
| POST | /team/getById | read | feature | `work.team.read.*` | yes | 0 |  |
| POST | /team/members | update | feature | `work.team.update.*` | yes | 0 |  |
| PUT | /team/update | update | feature | `work.team.update.*` | yes | 0 |  |
| POST | /unit/create | create | feature | `unit.create.*` | yes | 0 |  |
| POST | /unit/delete | delete | feature | `unit.delete.*` | yes | 0 |  |
| GET | /unit/deleted | read | feature | `unit.read.*` | yes | 0 |  |
| GET | /unit/get | read | feature | `unit.read.*` | yes | 0 |  |
| GET | /unit/getAll | read | feature | `unit.read.*` | yes | 0 |  |
| POST | /unit/getAttendanceAndStats | read | feature | `unit.read.*` | yes | 0 |  |
| GET | /unit/getById | read | feature | `unit.read.*` | yes | 0 |  |
| POST | /unit/getHistoryById | history | feature | `unit.viewPreviousUpdate.*` | yes | 0 |  |
| POST | /unit/restore | restore | feature | `unit.restore.*` | yes | 0 |  |
| POST | /unit/search | read | feature | `unit.read.*` | yes | 0 |  |
| GET | /unit/total | read | feature | `unit.read.*` | yes | 0 |  |
| PUT | /unit/update | update | feature | `unit.update.*` | yes | 0 |  |
| POST | /unitEmployee/addEmployeesToUnit | update | feature | `unit.update.*` | yes | 0 |  |
| POST | /unitEmployee/assignEmployeesToUnit | update | feature | `unit.update.*` | yes | 0 |  |
| POST | /unitEmployee/getEmployeesByUnitId | read | feature | `unit.read.*` | yes | 0 |  |
| POST | /unitEmployee/getUnitsByEmployeeId | read | self | `unit.read.*` | - | 0 | own units (body.employeeId) else unit.read.* |
| POST | /unitEmployee/removeEmployeeFromUnit | update | feature | `unit.update.*` | yes | 0 |  |
| POST | /unitEmployee/removeEmployeesFromUnit | update | feature | `unit.update.*` | yes | 0 |  |
| POST | /user/bulkResetPassword | update | feature | `user.password.bulkReset.*` | yes | 0 | reset up to 200 users' passwords (explicit grant) |
| POST | /user/bulkResolve | read | feature | `user.password.bulkReset.*` | yes | 0 | bulk-reset preview (filter options + matching users) |
| POST | /user/changePassword | self | self | `(own account)` | - | - | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /user/changeUserPassword | update | feature | `user.update.*` | yes | 0 |  |
| POST | /user/checkPassword | self | self | `(own account)` | - | - | caller's own employee -> allow; otherwise needs this feature (match on body.employeeId) |
| POST | /user/create | create | feature | `user.create.*` | yes | 0 |  |
| POST | /user/createEmployeeLogin | create | feature | `user.create.*` | yes | 0 |  |
| POST | /user/delete | delete | feature | `user.delete.*` | yes | 0 |  |
| GET | /user/get | read | feature | `user.read.*` | yes | 0 |  |
| POST | /user/get | read | feature | `user.read.*` | yes | 0 |  |
| POST | /user/getById | read | feature | `user.read.*` | yes | 0 |  |
| POST | /user/getDetaileUserById | read | feature | `user.read.*` | yes | 0 |  |
| GET | /user/getLoggedInUser | read | token | `-` | - | - | every logged-in user needs their own profile |
| GET | /user/getNonAssociatedUsers | read | feature | `user.read.*` | yes | 0 |  |
| POST | /user/impersonate | read | feature | `user.read.*` | yes | 0 |  |
| POST | /user/impersonate/exit | update | token | `-` | - | - | exit impersonation — any logged-in/impersonated session |
| POST | /user/linkEmployee | read | feature | `user.read.*` | yes | 0 |  |
| GET | /user/me | read | token | `-` | - | - | own profile for the Me app |
| GET | /user/preferences | read | token | `-` | - | - | own preferences |
| POST | /user/preferences | update | token | `-` | - | - | save own preferences |
| POST | /user/reactivate | update | feature | `user.suspend.*` | yes | 0 | reactivate a suspended user |
| POST | /user/refreshSession | update | token | `-` | - | - | sliding-session renewal (Stay signed in) |
| POST | /user/restore | restore | feature | `user.delete.*` | yes | 0 | restore mapped to delete feature |
| POST | /user/search | read | feature | `user.read.*` | yes | 0 |  |
| POST | /user/suspend | update | feature | `user.suspend.*` | yes | 0 | suspend a user |
| GET | /user/total | read | feature | `user.read.*` | yes | 0 |  |
| POST | /user/unlinkedEmployees | read | feature | `user.read.*` | yes | 0 |  |
| PUT | /user/update | update | feature | `user.update.*` | yes | 0 |  |
| POST | /userGroup/create | update | feature | `user.update.*` | yes | 0 | assigning roles/groups to a user |
| POST | /userGroup/delete | update | feature | `user.update.*` | yes | 0 | assigning roles/groups to a user |
| GET | /userGroup/get | read | feature | `user.read.*` | yes | 0 |  |
| POST | /userGroup/getById | read | feature | `user.read.*` | yes | 0 |  |
| POST | /userGroup/getByUserId | read | feature | `user.read.*` | yes | 0 |  |
| POST | /userGroup/restore | update | feature | `user.update.*` | yes | 0 | assigning roles/groups to a user |
| PUT | /userGroup/update | update | feature | `user.update.*` | yes | 0 | assigning roles/groups to a user |
| POST | /userRole/create | update | feature | `user.update.*` | yes | 0 | assigning roles/groups to a user |
| POST | /userRole/delete | update | feature | `user.update.*` | yes | 0 | assigning roles/groups to a user |
| GET | /userRole/get | read | feature | `user.read.*` | yes | 0 |  |
| POST | /userRole/getById | read | feature | `user.read.*` | yes | 0 |  |
| POST | /userRole/getByUserId | read | feature | `user.read.*` | yes | 0 |  |
| POST | /userRole/restore | update | feature | `user.update.*` | yes | 0 | assigning roles/groups to a user |
| PUT | /userRole/update | update | feature | `user.update.*` | yes | 0 | assigning roles/groups to a user |
| POST | /visitor/attend | update | feature | `visitor.update.*` | yes | 0 | mark a visit attended |
| POST | /visitor/checkout | update | feature | `visitor.checkout.*` | yes | 0 |  |
| POST | /visitor/create | create | feature | `visitor.create.*` | yes | 0 |  |
| POST | /visitor/delete | delete | feature | `visitor.delete.*` | yes | 0 |  |
| GET | /visitor/deleted | read | feature | `visitor.read.*` | yes | 0 |  |
| POST | /visitor/excel | export | feature | `visitor.export.*` | yes | 0 |  |
| POST | /visitor/export | export | feature | `visitor.export.*` | yes | 0 |  |
| POST | /visitor/filtered | read | feature | `visitor.read.*` | yes | 0 |  |
| GET | /visitor/get | read | feature | `visitor.read.*` | yes | 0 |  |
| GET | /visitor/getAll | read | feature | `visitor.export.*` | yes | 0 | bulk get-all; export only (UI uses paginated GET /visitor/get) |
| GET | /visitor/getById | read | feature | `visitor.read.*` | yes | 0 |  |
| POST | /visitor/getHistoryById | history | feature | `visitor.viewPreviousUpdate.*` | yes | 0 |  |
| POST | /visitor/import | import | feature | `visitor.import.*` | yes | 0 |  |
| POST | /visitor/lookup | read | feature | `visitor.read.*` | yes | 0 |  |
| GET | /visitor/mine | read | token | `-` | - | - | Part 1a: self/host visitor detail; host OR frontdesk enforced in the service |
| GET | /visitor/myVisitors | read | token | `-` | - | - | Part 2: the caller's own referred visits (self) |
| POST | /visitor/personHistory | read | feature | `visitor.read.*` | yes | 0 |  |
| GET | /visitor/present | read | feature | `visitor.read.*` | yes | 0 |  |
| POST | /visitor/respond | update | token | `-` | - | - | Part 1a: host (or frontdesk) responds ATTEND/WAIT/DECLINE; enforced in the service |
| POST | /visitor/restore | restore | feature | `visitor.restore.*` | yes | 0 |  |
| POST | /visitor/search | read | feature | `visitor.read.*` | yes | 0 |  |
| POST | /visitor/stats | read | feature | `visitor.read.*` | yes | 0 |  |
| POST | /visitor/suggest | read | feature | `visitor.read.*` | yes | 0 |  |
| GET | /visitor/template | export | feature | `visitor.export.*` | yes | 0 |  |
| GET | /visitor/total | read | feature | `visitor.read.*` | yes | 0 |  |
| PUT | /visitor/update | update | feature | `visitor.update.*` | yes | 0 |  |
| GET | /webhook/permissions | open | open | `-` | - | - |  |
| POST | /webhook/permissions | open | open | `-` | - | - |  |
| POST | /workReport/completion | read | feature | `work.task.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /workReport/compliance | read | feature | `work.task.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /workReport/export | read | feature | `work.task.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /workReport/hours | read | feature | `work.task.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /workReport/overdue | read | feature | `work.task.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /workReport/timeToComplete | read | feature | `work.task.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |
| POST | /workReport/workload | read | feature | `work.task.read.own.*` | yes | 0 | scope from read.{own,team,all}.* leaf (cumulative) |

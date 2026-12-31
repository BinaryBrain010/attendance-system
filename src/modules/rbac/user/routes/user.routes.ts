import express, { Router } from 'express';
import UserController from '../controller/user.controller';
import { passwordCheckLimiter } from '../helper/passwordCheck';

class UserRoutes {
  private router: Router;
  private controller: UserController;

  constructor() {
    this.router = express.Router();
    this.controller = new UserController();
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    /**
     * @swagger
     * /user/get:
     *   post:
     *     summary: Get paginated users
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               page:
     *                 type: integer
     *                 example: 1
     *               pageSize:
     *                 type: integer
     *                 example: 10
     *     responses:
     *       200:
     *         description: Users retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/PaginatedResponse'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.post('/get', this.controller.getAllUsers.bind(this.controller));
    
    /**
     * @swagger
     * /user/getNonAssociatedUsers:
     *   get:
     *     summary: Get users not associated with any group
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Non-associated users retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.get('/getNonAssociatedUsers', this.controller.getNonAssociatedUsers.bind(this.controller));
    
    /**
     * @swagger
     * /user/get:
     *   get:
     *     summary: Get all users with pagination, sorting, and filtering
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     parameters:
     *       - in: query
     *         name: page
     *         schema:
     *           type: integer
     *           default: 1
     *         description: Page number for pagination
     *       - in: query
     *         name: pageSize
     *         schema:
     *           type: integer
     *           default: 10
     *         description: Number of items per page
     *       - in: query
     *         name: sortBy
     *         schema:
     *           type: string
     *           enum: [username, createdAt, updatedAt]
     *           default: createdAt
     *         description: Field to sort by
     *       - in: query
     *         name: sortOrder
     *         schema:
     *           type: string
     *           enum: [asc, desc]
     *           default: desc
     *         description: Sort order (ascending or descending)
     *       - in: query
     *         name: filter
     *         schema:
     *           type: string
     *         description: Optional filter parameter. If set to "true", returns only id and username fields
     *       - in: query
     *         name: search
     *         schema:
     *           type: string
     *         description: Optional search term to filter by username
     *     responses:
     *       200:
     *         description: Users retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/PaginatedResponse'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.get('/get', this.controller.getAllUsersWithFilters.bind(this.controller));
    
    /**
     * @swagger
     * /user/search:
     *   post:
     *     summary: Search users
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               searchTerm:
     *                 type: string
     *                 example: "John"
     *               page:
     *                 type: integer
     *                 example: 1
     *               pageSize:
     *                 type: integer
     *                 example: 10
     *     responses:
     *       200:
     *         description: Search results retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/PaginatedResponse'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.post('/search', this.controller.searchUsers.bind(this.controller));
    
    /**
     * @swagger
     * /user/getById:
     *   post:
     *     summary: Get user by ID
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - id
     *             properties:
     *               id:
     *                 type: string
     *                 example: "123e4567-e89b-12d3-a456-426614174000"
     *     responses:
     *       200:
     *         description: User retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       401:
     *         $ref: '#/components/responses/401'
     *       404:
     *         $ref: '#/components/responses/404'
     */
    this.router.post('/getById', this.controller.getUserById.bind(this.controller));
    
    /**
     * @swagger
     * /user/getLoggedInUser:
     *   get:
     *     summary: Get currently logged in user
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Logged in user retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.get('/getLoggedInUser', this.controller.getLoggedInUser.bind(this.controller));

    // 8d/8e: "Me" app — own profile + preferences (every logged-in user, own data only).
    this.router.get('/me', this.controller.getMyProfile.bind(this.controller));
    this.router.post('/refreshSession', this.controller.refreshSession.bind(this.controller)); // sliding-session renewal
    this.router.get('/preferences', this.controller.getMyPreferences.bind(this.controller));
    this.router.post('/preferences', this.controller.saveMyPreferences.bind(this.controller));

    /**
     * @swagger
     * /user/checkPassword:
     *   post:
     *     summary: Check if password matches previous password
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - password
     *             properties:
     *               password:
     *                 type: string
     *                 format: password
     *                 example: "oldPassword123"
     *     responses:
     *       200:
     *         description: Password check completed
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.post('/checkPassword', passwordCheckLimiter, this.controller.checkPreviousPassword.bind(this.controller));
    
    /**
     * @swagger
     * /user/changePassword:
     *   post:
     *     summary: Change current user's password
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - password
     *             properties:
     *               password:
     *                 type: string
     *                 format: password
     *                 example: "newPassword123"
     *     responses:
     *       200:
     *         description: Password changed successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       400:
     *         $ref: '#/components/responses/400'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.post('/changePassword', passwordCheckLimiter, this.controller.changePassword.bind(this.controller));
    
    /**
     * @swagger
     * /user/changeUserPassword:
     *   post:
     *     summary: Change password for a specific user
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - userId
     *               - password
     *             properties:
     *               userId:
     *                 type: string
     *                 example: "123e4567-e89b-12d3-a456-426614174000"
     *               password:
     *                 type: string
     *                 format: password
     *                 example: "newPassword123"
     *     responses:
     *       200:
     *         description: Password changed successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       400:
     *         $ref: '#/components/responses/400'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.post('/changeUserPassword', this.controller.changeUserPassword.bind(this.controller));
    
    /**
     * @swagger
     * /user/getDetaileUserById:
     *   post:
     *     summary: Get detailed user information by ID
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - id
     *             properties:
     *               id:
     *                 type: string
     *                 example: "123e4567-e89b-12d3-a456-426614174000"
     *     responses:
     *       200:
     *         description: Detailed user information retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       401:
     *         $ref: '#/components/responses/401'
     *       404:
     *         $ref: '#/components/responses/404'
     */
    this.router.post('/getDetaileUserById', this.controller.getDetailedUser.bind(this.controller));
    
    /**
     * @swagger
     * /user/create:
     *   post:
     *     summary: Create a new user
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - username
     *               - password
     *             properties:
     *               username:
     *                 type: string
     *                 example: "johndoe"
     *               password:
     *                 type: string
     *                 format: password
     *                 example: "password123"
     *     responses:
     *       201:
     *         description: User created successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       400:
     *         $ref: '#/components/responses/400'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.post('/create', this.controller.createUser.bind(this.controller));
    
    /**
     * @swagger
     * /user/total:
     *   get:
     *     summary: Get total users count
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     responses:
     *       200:
     *         description: Total count retrieved successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       401:
     *         $ref: '#/components/responses/401'
     */
    this.router.get('/total', this.controller.totalUsers.bind(this.controller));
    
    /**
     * @swagger
     * /user/update:
     *   put:
     *     summary: Update a user
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - id
     *             properties:
     *               id:
     *                 type: string
     *                 example: "123e4567-e89b-12d3-a456-426614174000"
     *               data:
     *                 type: object
     *     responses:
     *       200:
     *         description: User updated successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       400:
     *         $ref: '#/components/responses/400'
     *       401:
     *         $ref: '#/components/responses/401'
     *       404:
     *         $ref: '#/components/responses/404'
     */
    this.router.put('/update', this.controller.updateUser.bind(this.controller));

    // Link / unlink a login to an employee, and list employees with no login (for the picker).
    this.router.post('/linkEmployee', this.controller.linkEmployee.bind(this.controller));
    this.router.post('/unlinkedEmployees', this.controller.unlinkedEmployees.bind(this.controller));
    // Create a login for an existing employee (employee detail "Create login"). Gated user.create.*.
    this.router.post('/createEmployeeLogin', this.controller.createEmployeeLogin.bind(this.controller));

    // Bulk password reset (Access Control > Users). Both gated on the EXPLICIT feature
    // user.password.bulkReset.* (not implied by user.*). resolve = read-only preview; bulkResetPassword
    // = the mutation (max 200/call, revokes sessions, per-user audit).
    this.router.post('/bulkResolve', this.controller.bulkResolveReset.bind(this.controller));
    this.router.post('/bulkResetPassword', this.controller.bulkResetPassword.bind(this.controller));

    // Impersonation ("login as user"): start (admin, user.impersonate.*) and exit (the impersonated
    // session closes itself via its token claim).
    this.router.post('/impersonate', this.controller.impersonate.bind(this.controller));
    this.router.post('/impersonate/exit', this.controller.exitImpersonation.bind(this.controller));

    /**
     * @swagger
     * /user/restore:
     *   post:
     *     summary: Restore a deleted user
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - id
     *             properties:
     *               id:
     *                 type: string
     *                 example: "123e4567-e89b-12d3-a456-426614174000"
     *     responses:
     *       200:
     *         description: User restored successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       401:
     *         $ref: '#/components/responses/401'
     *       404:
     *         $ref: '#/components/responses/404'
     */
    this.router.post('/restore', this.controller.restoreUser.bind(this.controller));
    
    /**
     * @swagger
     * /user/delete:
     *   post:
     *     summary: Delete a user (soft delete)
     *     tags: [Users]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       required: true
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             required:
     *               - id
     *             properties:
     *               id:
     *                 type: string
     *                 example: "123e4567-e89b-12d3-a456-426614174000"
     *     responses:
     *       200:
     *         description: User deleted successfully
     *         content:
     *           application/json:
     *             schema:
     *               $ref: '#/components/schemas/Success'
     *       401:
     *         $ref: '#/components/responses/401'
     *       404:
     *         $ref: '#/components/responses/404'
     */
    this.router.post('/delete', this.controller.deleteUser.bind(this.controller));
    // Phase 3b: suspend / reactivate (user.suspend.*) — blocks login + revokes sessions, audited.
    this.router.post('/suspend', this.controller.suspendUser.bind(this.controller));
    this.router.post('/reactivate', this.controller.reactivateUser.bind(this.controller));
  }
  

  public getRouter(): Router {
    return this.router;
  }
}

export default UserRoutes;

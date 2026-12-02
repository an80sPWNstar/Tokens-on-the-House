// Shared tuning constants. PROTECTED: do not modify this file.
export const WORLD_W = 480;
export const WORLD_H = 640;

// Paddle
export const PADDLE_W = 96;
export const PADDLE_H = 14;
export const PADDLE_Y = 596;      // top edge of the paddle, fixed
export const PADDLE_SPEED = 480;  // px/s at full input

// Ball
export const BALL_R = 7;
export const BALL_SPEED = 320;    // launch speed
export const BALL_MAX_SPEED = 560;
export const SPEED_PER_BRICK = 4; // speed added per brick destroyed
export const MAX_BOUNCE_RAD = 1.0471975511965976; // 60 degrees off vertical

// Bricks
export const BRICK_COLS = 10;
export const BRICK_ROWS = 6;
export const BRICK_W = 44;
export const BRICK_H = 20;
export const BRICK_GAP = 4;
export const BRICK_LEFT = 2;      // x of the leftmost brick column (row spans 2..478)
export const BRICK_TOP = 70;      // y of the top brick row

// Rules
export const LIVES = 3;
export const POINTS_PER_ROW = [70, 60, 50, 40, 30, 20]; // row 0 is the top row

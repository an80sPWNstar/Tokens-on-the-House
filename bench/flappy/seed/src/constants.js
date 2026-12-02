// Shared tuning constants. PROTECTED: do not modify this file.
export const WORLD_W = 480;
export const WORLD_H = 640;

export const GRAVITY = 1800;      // px/s^2, downward (+y is down)
export const FLAP_VY = -520;      // px/s, velocity set instantly on a flap
export const MAX_FALL_VY = 900;   // px/s, downward speed clamp

export const BIRD_X = 120;        // bird never moves horizontally
export const BIRD_R = 14;         // bird collision radius

export const PIPE_W = 70;
export const PIPE_GAP = 160;      // vertical opening height
export const PIPE_SPEED = 160;    // px/s leftward
export const PIPE_SPACING = 220;  // px between successive pipe left edges
export const GAP_MARGIN = 80;     // min px from gap edge to world top/bottom

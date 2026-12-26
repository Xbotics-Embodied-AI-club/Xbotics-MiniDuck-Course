/**
 * Port of firmware/src/control/heading_hold.h. The walking policy does not know its heading; told to go straight on, it
 * would drift off by a few degrees a second. While the user does not steer, the duck is steered back to the heading it had.
 */
export const HEADING_HOLD_KP = 1.5;
export const HEADING_HOLD_MAX_CORR = 0.5;

export class HeadingHold {
  private locked = false;
  private errRad = 0;

  /**
   * One control step. `straight`: the duck walks upright, forward, back or sideways, and nobody steers. The first such step
   * sets the heading to keep. Returns the turning speed to add to the command, in rad/s, positive to the left.
   */
  update(straight: boolean, gyro: ArrayLike<number>, projGravity: ArrayLike<number>, dtS: number): number {
    if (!straight || !this.locked) {
      this.locked = straight;
      this.errRad = 0;
      return 0;
    }
    // Turning about the vertical, whichever way the trunk leans.
    const yawRate = -(gyro[0] * projGravity[0] + gyro[1] * projGravity[1] + gyro[2] * projGravity[2]);
    const err = this.errRad + yawRate * dtS;
    this.errRad = Math.atan2(Math.sin(err), Math.cos(err));
    return Math.max(-HEADING_HOLD_MAX_CORR, Math.min(HEADING_HOLD_MAX_CORR, -HEADING_HOLD_KP * this.errRad));
  }
}

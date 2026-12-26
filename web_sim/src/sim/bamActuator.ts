import { ACT_DIM, type BamParams } from "./types";

/** MuJoCo mjtConstraint::mjCNSTR_FRICTION_DOF enum value (stable across MuJoCo 3.x). */
const MJ_CNSTR_FRICTION_DOF = 1;

export interface MujocoBamViews {
  time: number;
  qpos: Float64Array;
  qvel: Float64Array;
  ctrl: Float64Array;
  qfrc_bias: Float64Array;
  qfrc_constraint: Float64Array;
  qfrc_actuator: Float64Array;
  efc_id: Int32Array;
  efc_type: Int32Array;
  efc_force: Float64Array;
  dof_frictionloss: Float64Array;
  dof_damping: Float64Array;
}

/**
 * 1:1 port of BAM's Feetech STS3215Actuator + Model (M6 directional Stribeck
 * quadratic load-dependent friction) + MujocoController bus voltage sag.
 *
 * Mirrors `bam/mujoco.py`, `bam/feetech/actuator.py`, `bam/actuator.py`,
 * and `bam/model.py` so browser 200 Hz physics matches `deploy/cpu_duck.py`.
 */
export class FeetechBamController {
  readonly params: BamParams;
  readonly actIndices: Int32Array;
  readonly jointIndices: Int32Array;
  readonly qposIndices: Int32Array;
  readonly dofIndices: Int32Array;

  readonly qTarget = new Float64Array(ACT_DIM);
  readonly qTargetSmooth = new Float64Array(ACT_DIM);
  readonly prevMotorTorque = new Float64Array(ACT_DIM);

  lastTs = 0;
  lastBusVoltage: number;
  lastMaxTorqueRatio = 0;
  torqueEnabled = true;

  private readonly frictionForceBuf = new Float64Array(ACT_DIM);

  constructor(
    params: BamParams,
    actIndices: number[],
    jointIndices: number[],
    qposIndices: number[],
    dofIndices: number[],
  ) {
    this.params = params;
    this.actIndices = Int32Array.from(actIndices);
    this.jointIndices = Int32Array.from(jointIndices);
    this.qposIndices = Int32Array.from(qposIndices);
    this.dofIndices = Int32Array.from(dofIndices);
    this.lastBusVoltage = params.vin;
  }

  reset(qpos: Float64Array, defaultPose: ArrayLike<number>, simTime = 0): void {
    for (let i = 0; i < ACT_DIM; i++) {
      this.qTarget[i] = defaultPose[i];
      this.qTargetSmooth[i] = defaultPose[i];
      this.prevMotorTorque[i] = 0;
    }
    // Match `controller.reset(data.qpos)` then `q_target[:] = default_pose`.
    void qpos;
    this.lastTs = simTime;
    this.lastBusVoltage = this.params.vin;
    this.lastMaxTorqueRatio = 0;
  }

  setTarget(target: ArrayLike<number>): void {
    for (let i = 0; i < ACT_DIM; i++) {
      this.qTarget[i] = target[i];
    }
  }

  /**
   * Execute one 200 Hz actuator + friction update before `mj_step`.
   */
  update(views: MujocoBamViews): void {
    const p = this.params;
    const dt = views.time - this.lastTs;
    this.lastTs = views.time;

    // 1. Bus voltage load sag from previous step's total |motor torque|.
    let load = 0;
    for (let i = 0; i < ACT_DIM; i++) {
      load += Math.abs(this.prevMotorTorque[i]);
    }
    let vinEff = p.vin;
    if (p.vin_drop_gain > 0) {
      vinEff = Math.max(p.vin_min, p.vin - p.vin_drop_gain * load);
    }
    this.lastBusVoltage = vinEff;

    // 2. STS3215 position P-loop with target velocity clamp + DC motor back-EMF torque.
    const maxStep = p.max_velocity * dt;
    const gain = p.kp * p.error_gain * p.error_gain_ratio;
    const ktOverR = p.kt / p.R;
    const kt2OverR = (p.kt * p.kt) / p.R;
    let maxRatio = 0;

    for (let i = 0; i < ACT_DIM; i++) {
      const q = views.qpos[this.qposIndices[i]];
      const dq = views.qvel[this.dofIndices[i]];

      let qs = this.qTarget[i];
      const lo = this.qTargetSmooth[i] - maxStep;
      const hi = this.qTargetSmooth[i] + maxStep;
      if (qs < lo) qs = lo;
      else if (qs > hi) qs = hi;
      this.qTargetSmooth[i] = qs;

      let torque = 0;
      if (this.torqueEnabled) {
        let duty = (qs - q) * gain;
        if (duty < -p.max_pwm) duty = -p.max_pwm;
        else if (duty > p.max_pwm) duty = p.max_pwm;
        const volts = vinEff * duty;
        torque = ktOverR * volts - kt2OverR * dq;
      }

      this.prevMotorTorque[i] = torque;
      views.ctrl[this.actIndices[i]] = torque;
      const ratio = p.force_limit > 0 ? Math.abs(torque) / p.force_limit : 0;
      if (ratio > maxRatio) maxRatio = ratio;
    }
    this.lastMaxTorqueRatio = maxRatio;

    // 3. Extract existing DOF friction constraint forces from MuJoCo efc arrays.
    this.frictionForceBuf.fill(0);
    const nefc = views.efc_id.length;
    for (let k = 0; k < nefc; k++) {
      if (views.efc_type[k] !== MJ_CNSTR_FRICTION_DOF) continue;
      const eid = views.efc_id[k];
      for (let i = 0; i < ACT_DIM; i++) {
        if (this.jointIndices[i] === eid) {
          this.frictionForceBuf[i] += views.efc_force[k];
          break;
        }
      }
    }

    // 4. BAM M6 directional Stribeck + quadratic load-dependent friction budget.
    for (let i = 0; i < ACT_DIM; i++) {
      const dof = this.dofIndices[i];
      const dq = views.qvel[dof];
      const tauExt =
        -views.qfrc_bias[dof] +
        views.qfrc_constraint[dof] -
        this.frictionForceBuf[i];
      const tauMot = views.qfrc_actuator[dof];

      const gearboxTorque = Math.abs(
        tauExt * p.load_friction_external - tauMot * p.load_friction_motor,
      );
      const gearboxTorqueStribeck = Math.abs(
        tauExt * p.load_friction_external_stribeck -
          tauMot * p.load_friction_motor_stribeck,
      );
      const stribeckCoeff = Math.exp(
        -Math.pow(Math.abs(dq / p.dtheta_stribeck), p.alpha),
      );

      let frictionloss =
        p.friction_base +
        gearboxTorque +
        stribeckCoeff * (p.friction_stribeck + gearboxTorqueStribeck);

      // Quadratic coupling term when motor and external torque oppose each other.
      const signExt = tauExt > 0 ? 1 : tauExt < 0 ? -1 : 0;
      const signMot = tauMot > 0 ? 1 : tauMot < 0 ? -1 : 0;
      if (signExt !== signMot) {
        const absExt = Math.abs(tauExt);
        const absMot = Math.abs(tauMot);
        if (absExt < absMot) {
          frictionloss +=
            stribeckCoeff * p.load_friction_external_quad * absExt * absExt;
        } else if (absExt > absMot) {
          frictionloss +=
            stribeckCoeff * p.load_friction_motor_quad * absMot * absMot;
        }
      }

      views.dof_frictionloss[dof] = frictionloss;
      views.dof_damping[dof] = p.friction_viscous;
    }
  }
}

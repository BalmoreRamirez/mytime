import Swal from "sweetalert2";

const alertClasses = {
  popup: "mytime-alert-popup",
  title: "mytime-alert-title",
  htmlContainer: "mytime-alert-message",
  actions: "mytime-alert-actions",
  confirmButton: "mytime-alert-confirm",
  cancelButton: "mytime-alert-cancel",
};

export async function confirmGoalDeletion(goalName: string) {
  const result = await Swal.fire({
    icon: "warning",
    title: "¿Eliminar este objetivo?",
    text: `Se eliminarán «${goalName}» y su progreso. Las actividades asociadas se conservarán sin este vínculo.`,
    showCancelButton: true,
    confirmButtonText: "Eliminar objetivo",
    cancelButtonText: "Conservar objetivo",
    reverseButtons: true,
    focusCancel: true,
    buttonsStyling: false,
    customClass: alertClasses,
  });

  return result.isConfirmed;
}

export function showSuccessToast(message: string) {
  void Swal.fire({
    toast: true,
    icon: "success",
    title: message,
    position: "top-end",
    showConfirmButton: false,
    timer: 2600,
    timerProgressBar: true,
    buttonsStyling: false,
    customClass: {
      popup: "mytime-alert-toast",
      title: "mytime-alert-toast-title",
    },
  });
}
